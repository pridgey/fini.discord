import type { ButtonHandler } from "../../types/handlers";
import { ButtonInteraction, MessageFlags } from "discord.js";
import { getServerStatus } from "../../modules/minecraft/checkServerStatus";
import {
  bootServer,
  isServerBusy,
  withServerLock,
} from "../../modules/minecraft/serverControl";

export const namespace = "minecraft_server";

export const execute: ButtonHandler["execute"] = async (
  interaction: ButtonInteraction,
  _args: string[],
) => {
  try {
    // An old Start button can still be pressed after someone else started it,
    // or while a restart is between its stop and its start
    if (isServerBusy() || (await getServerStatus())) {
      await interaction.reply({
        content: isServerBusy()
          ? "The server is already starting or restarting."
          : "The server is already running.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }

    // Booting can outlive the interaction token, so never let a status
    // update take down the actual server start
    const sendStatus = async (content: string) => {
      try {
        await interaction.followUp({ content });
      } catch (error) {
        console.error("Failed to send Minecraft status update:", error);
      }
    };

    // A user has requested to start the server
    await interaction.update({
      content: `<@${interaction.user.id}> has started the Minecraft server! Starting...`,
      components: [],
    });

    const ran = await withServerLock(() => bootServer(sendStatus));
    if (!ran) {
      await sendStatus("The server is already starting or restarting.");
    }
  } catch (error) {
    console.error("Error handling minecraft-server button actions:", error);
    await interaction.reply({
      content: "❌ Failed to handle minecraft server action",
    });
  }
};
