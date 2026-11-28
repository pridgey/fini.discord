import type { ButtonHandler } from "../../types/handlers";
import { ButtonInteraction, MessageFlags } from "discord.js";
import {
  BULK_SELL_NAMESPACE,
  confirmSale,
  MARKED_SOURCE,
  planMessage,
  previewSale,
  soldMessage,
} from "../../modules/finicards/bulkSell";

export const namespace = BULK_SELL_NAMESPACE;

/**
 * Selling many cards to Fini: `modules/finicards/bulkSell.ts`.
 *
 *   v2_bulk_sell:<source>:<userId>                          shows what would sell, privately (P1)
 *   v2_bulk_sell:<source>:<userId>:all                      the same sale with last copies in it (P2)
 *   v2_bulk_sell:<source>:<userId>:back                     back to the sale without them (P1)
 *   v2_bulk_sell:<source>:<userId>:cancel                   keeps them
 *   v2_bulk_sell:<source>:<userId>:confirm:<fingerprint>    sells exactly what P1 showed
 *   v2_bulk_sell:<source>:<userId>:confirmall:<fingerprint> sells exactly what P2 showed
 *
 * `source` is a collection's pagination context id, or "marked".
 */
export const execute: ButtonHandler["execute"] = async (
  interaction: ButtonInteraction,
  args: string[],
) => {
  const [source, userId, step, fingerprint] = args;
  const serverId = interaction.guildId ?? "";

  if (userId !== interaction.user.id) {
    await interaction.reply({
      content: "These aren't your cards to sell.",
      flags: [MessageFlags.Ephemeral],
    });
    return;
  }

  try {
    if (!step) {
      // From under a collection: the plan is the player's business alone.
      await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
      await interaction.editReply(
        await previewSale({ source, userId, serverId }),
      );
      return;
    }

    if (step === "cancel") {
      await interaction.update({ content: "Nothing was sold.", components: [] });
      return;
    }

    await interaction.deferUpdate();

    if (step === "all" || step === "back") {
      await interaction.editReply(
        await previewSale(
          { source, userId, serverId },
          { includeLastCopies: step === "all" },
        ),
      );
      return;
    }

    const includeLastCopies = step === "confirmall";
    if (!includeLastCopies && step !== "confirm") return;
    const result = await confirmSale({
      source,
      userId,
      serverId,
      includeLastCopies,
      fingerprint: fingerprint ?? "",
      username: interaction.user.username,
      serverName: interaction.guild?.name ?? "unknown guild name",
    });

    if (result.status === "busy") return;
    if (result.status === "gone") {
      await interaction.editReply({ content: result.reason, components: [] });
      return;
    }
    if (result.status === "changed") {
      await interaction.editReply(
        planMessage(
          result.plan,
          result.source,
          { source, userId },
          {
            includeLastCopies,
            note: "Your cards changed since this was shown, so nothing was sold. This is the sale now:\n",
          },
        ),
      );
      return;
    }
    await interaction.editReply({
      content: `${soldMessage(result)}${source === MARKED_SOURCE ? "" : " The collection above won't show it until you run `/finicard collection` again."}`,
      components: [],
    });
  } catch (error) {
    console.error("Error during a bulk sale:", error, { args });
    const failed = {
      content: "Something went wrong with that sale.",
      flags: [MessageFlags.Ephemeral] as [MessageFlags.Ephemeral],
    };
    if (interaction.replied || interaction.deferred)
      await interaction.followUp(failed).catch(() => undefined);
    else await interaction.reply(failed).catch(() => undefined);
  }
};
