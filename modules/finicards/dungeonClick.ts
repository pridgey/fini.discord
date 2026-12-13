import { MessageFlags, type MessageComponentInteraction } from "discord.js";
import { buildRunMessage, settleRun } from "./dungeonFlow";
import { act, getRun, type DungeonAction } from "./dungeonStore";
import { announcePiecesFound } from "./pieceNotice";

/* Runs with a click being handled right now. A click reads the run, resolves a
   move and writes it back across several awaits, so two clicks arriving
   together would both see the same step - and on a walk-out, both be paid.
   Shared by the run's buttons and its tonic dropdown. */
const inFlight = new Set<string>();

/**
 * One click on a dungeon run, from a button or the tonic dropdown: checks it's
 * the owner's, applies it, settles the run if it ended, and redraws the
 * message in place. A null action is one that didn't parse.
 *
 * The run's message is public and edited in place, so anyone can see its
 * controls - only the run's owner can use them.
 */
export const handleDungeonClick = async (
  interaction: MessageComponentInteraction,
  runId: string,
  stepRaw: string,
  action: DungeonAction | null,
): Promise<void> => {
  const refuse = (content: string) =>
    interaction.reply({ content, flags: [MessageFlags.Ephemeral] });

  const run = await getRun(runId);

  if (!run) {
    await refuse("❌ That run no longer exists.");
    return;
  }
  if (run.user_id !== interaction.user.id) {
    await refuse(
      "❌ This isn't your run. Start your own with `/finicard dungeon`.",
    );
    return;
  }
  if (inFlight.has(runId)) {
    await refuse("Still resolving your last click.");
    return;
  }

  inFlight.add(runId);

  try {
    // Rendering the next view can outlast Discord's three-second window.
    await interaction.deferUpdate();

    const outcome = action
      ? await act(
          runId,
          interaction.user.id,
          Number.parseInt(stepRaw, 10),
          action,
        )
      : ({ ok: false, reason: "That button isn't one I recognise." } as const);

    if (!outcome.ok) {
      await interaction.followUp({
        content: `❌ ${outcome.reason}`,
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }

    let current = outcome.run;

    if (current.state !== "active") {
      const reward = await settleRun(current, {
        userId: current.user_id,
        serverId: current.server_id,
        username: interaction.user.username,
        servername: interaction.guild?.name ?? "unknown guild name",
      });
      current = { ...current, reward };
      // A piece walked out with is news on the server.
      void announcePiecesFound(
        interaction.client,
        current.server_id,
        current.user_id,
        reward.items ?? [],
      );
    }

    await interaction.editReply(await buildRunMessage(current));
  } finally {
    inFlight.delete(runId);
  }
};
