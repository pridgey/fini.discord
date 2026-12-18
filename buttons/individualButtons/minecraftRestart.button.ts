import type { ButtonHandler } from "../../types/handlers";
import { ButtonInteraction, MessageFlags } from "discord.js";
import { getServerStatus } from "../../modules/minecraft/checkServerStatus";
import {
  isServerBusy,
  restartServer,
  withServerLock,
} from "../../modules/minecraft/serverControl";

export const namespace = "minecraft_restart";

/**
 * The confirm button /minecraft-restart posts when other people are on the
 * server. `args` is [requesterId, expiresAt]. Anyone who can see the message
 * can press it, which is the point, except the person who asked.
 */
export const execute: ButtonHandler["execute"] = async (
  interaction: ButtonInteraction,
  args: string[],
) => {
  const [requesterId, expiresAtText] = args;
  const expiresAt = Number(expiresAtText);

  if (interaction.user.id === requesterId) {
    await interaction.reply({
      content:
        "Someone else on the server has to confirm a restart you asked for.",
      flags: [MessageFlags.Ephemeral],
    });
    return;
  }

  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    await interaction.update({
      content: `<@${requesterId}>'s restart request expired. Run \`/minecraft-restart\` again if it's still needed.`,
      components: [],
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (isServerBusy()) {
    await interaction.reply({
      content: "The server is already starting or restarting.",
      flags: [MessageFlags.Ephemeral],
    });
    return;
  }

  if (!(await getServerStatus())) {
    await interaction.update({
      content:
        "The server isn't running anymore, so there's nothing to restart. Start it with `/minecraft-server`.",
      components: [],
    });
    return;
  }

  await interaction.update({
    content: `<@${interaction.user.id}> confirmed <@${requesterId}>'s restart. Restarting the Minecraft server.`,
    components: [],
    allowedMentions: { parse: [] },
  });

  // A restart takes minutes, longer than the interaction token's patience
  // allows for, so status updates must never take the restart down with them
  const sendStatus = async (content: string) => {
    try {
      await interaction.followUp({ content });
    } catch (error) {
      console.error("Failed to send Minecraft status update:", error);
    }
  };

  const ran = await withServerLock(() => restartServer(sendStatus));
  if (!ran) {
    await sendStatus("The server is already starting or restarting.");
  }
};
