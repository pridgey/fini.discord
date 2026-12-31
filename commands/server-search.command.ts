import type { SlashCommand } from "../types/handlers";
import { SlashCommandBuilder } from "@discordjs/builders";
import { ChatInputCommandInteraction, MessageFlags } from "discord.js";
import { isSearchEnabled } from "../modules/serverSearch/config";
import { formatDate } from "../modules/serverSearch/search";
import { searchStore } from "../modules/serverSearch/store";
import { isAdmin } from "../utilities/discord/isAdmin";

export const data = new SlashCommandBuilder()
  .setName("server-search")
  .setDescription("Fini's search of this server's messages, and your say in it")
  .addSubcommand((sub) =>
    sub
      .setName("status")
      .setDescription("What Fini has stored, and whether you're included"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("opt-out")
      .setDescription(
        "Delete Fini's copy of your messages and stop storing them",
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("opt-in")
      .setDescription("Let Fini store and search your messages again"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("nickname")
      .setDescription("[Bot admin] Tell Fini another name someone goes by")
      .addStringOption((option) =>
        option
          .setName("name")
          .setDescription("The other name, one word")
          .setMaxLength(32)
          .setRequired(true),
      )
      .addUserOption((option) =>
        option
          .setName("user")
          .setDescription("Who it means. Leave empty to forget the name"),
      ),
  );

/** Does what was asked and returns what to tell the user. */
const run = (interaction: ChatInputCommandInteraction): string => {
  const { guildId, user, options } = interaction;
  if (!guildId || !isSearchEnabled(guildId)) {
    return "Message search isn't on in this server, and nothing here is stored for it.";
  }
  const store = searchStore();

  switch (options.getSubcommand()) {
    case "opt-out": {
      const deleted = store.optOut(guildId, user.id);
      return `Done. I deleted my copy of your messages (${deleted.toLocaleString()}) and won't store new ones. Other people's messages that mention you are still searchable.`;
    }
    case "opt-in":
      store.optIn(guildId, user.id);
      return "Done. Your messages from now on can be found in searches.";
    case "nickname": {
      if (!isAdmin(user.id)) return "Only the bot admin can set nicknames.";
      const name = options.getString("name", true).trim();
      const person = options.getUser("user");
      if (!person) {
        return store.removeNickname(guildId, name)
          ? `Forgot the name ${name}.`
          : `I didn't know anyone called ${name}.`;
      }
      store.setNickname(guildId, name, {
        id: person.id,
        username: person.username,
        global_name: person.globalName,
      });
      return `Got it: ${name} is ${person.displayName}.`;
    }
    default: {
      const { count, oldest } = store.countMessages(guildId);
      return [
        count && oldest
          ? `I can search ${count.toLocaleString()} messages from channels everyone here can see, going back to ${formatDate(oldest)}. Try "hey fini who said...".`
          : "I haven't stored any messages here yet.",
        "The copy stays on Fini's own computer, and messages deleted from Discord are deleted from it too.",
        store.hasOptedOut(guildId, user.id)
          ? "You've opted out, so yours aren't included. `/server-search opt-in` changes that."
          : "Yours are included. `/server-search opt-out` deletes them and keeps new ones out.",
      ].join("\n");
    }
  }
};

export const execute: SlashCommand["execute"] = async (
  interaction: ChatInputCommandInteraction,
  logCommand: () => void,
) => {
  await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
  try {
    await interaction.editReply(run(interaction));
  } catch (err) {
    console.error("Error running /server-search command", { error: err });
    await interaction.editReply("Something went wrong, and nothing changed.");
  } finally {
    logCommand();
  }
};
