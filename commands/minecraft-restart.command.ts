import type { SlashCommand } from "../types/handlers";
import { SlashCommandBuilder } from "@discordjs/builders";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
} from "discord.js";
import { getServerStatus } from "../modules/minecraft/checkServerStatus";
import { getServerPlayers } from "../modules/minecraft/getServerPlays";
import { MINECRAFT_BOT_NAMES } from "../modules/minecraft/minecraft.config";
import { humanPlayers } from "../modules/minecraft/parsePlayerList";
import {
  CONFIRM_WINDOW_MS,
  isServerBusy,
  restartNeedsConfirmation,
  restartServer,
  withServerLock,
} from "../modules/minecraft/serverControl";

export const data = new SlashCommandBuilder()
  .setName("minecraft-restart")
  .setDescription(
    "Restarts the Fini Minecraft server (someone else confirms if others are playing)",
  );

export const execute: SlashCommand["execute"] = async (
  interaction: ChatInputCommandInteraction,
  logCommand: () => void,
) => {
  await interaction.deferReply();

  if (isServerBusy()) {
    await interaction.editReply(
      "The server is already starting or restarting.",
    );
    logCommand();
    return;
  }

  if (!(await getServerStatus())) {
    await interaction.editReply(
      "The Fini Minecraft server isn't running. Start it with `/minecraft-server`.",
    );
    logCommand();
    return;
  }

  const list = await getServerPlayers();
  const humans = list === null ? null : humanPlayers(list, MINECRAFT_BOT_NAMES);

  if (restartNeedsConfirmation(humans)) {
    const who =
      humans === null
        ? "I couldn't read who's online"
        : `Online now: ${humans.join(", ")}`;
    const expiresAt = Date.now() + CONFIRM_WINDOW_MS;
    const confirm = new ButtonBuilder()
      .setCustomId(`minecraft_restart:${interaction.user.id}:${expiresAt}`)
      .setLabel("Confirm restart")
      .setStyle(ButtonStyle.Danger);

    await interaction.editReply({
      content: [
        `<@${interaction.user.id}> wants to restart the Minecraft server.`,
        `${who}. Someone other than the requester needs to confirm.`,
        `This button expires <t:${Math.floor(expiresAt / 1000)}:R>.`,
      ].join("\n"),
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(confirm),
      ],
      allowedMentions: { parse: [] },
    });
    logCommand();
    return;
  }

  const sendStatus = async (content: string) => {
    try {
      await interaction.followUp({ content });
    } catch (error) {
      console.error("Failed to send Minecraft status update:", error);
    }
  };

  await interaction.editReply({
    content: `<@${interaction.user.id}> is restarting the Minecraft server.`,
    allowedMentions: { parse: [] },
  });
  logCommand();

  const ran = await withServerLock(() => restartServer(sendStatus));
  if (!ran) {
    await sendStatus("The server is already starting or restarting.");
  }
};
