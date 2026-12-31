import type { Message } from "discord.js";
import type { ServerSearch } from "./answer";
import { isSearchEnabled } from "./config";
import { relatedTerms } from "./expand";
import { searchMessages } from "./search";
import { searchStore } from "./store";
import { isAgeRestricted, searchableChannels } from "./visibility";

/**
 * Lets one "hey fini" message search its server, or undefined where that
 * isn't on. Never throws: chat has to work without it.
 */
export const serverSearchFor = (message: Message): ServerSearch | undefined => {
  const { guild } = message;
  if (!guild || !isSearchEnabled(guild.id) || message.channel.isDMBased()) {
    return undefined;
  }

  try {
    const store = searchStore();
    if (!store.countMessages(guild.id).count) return undefined;

    const ageRestricted = isAgeRestricted(message.channel);
    const nicknames = store.nicknames(guild.id);
    return {
      guildId: guild.id,
      askerName: message.author.displayName,
      people: [
        ...new Set([
          ...store.memberNames(guild.id),
          ...nicknames.map(({ nickname }) => nickname),
        ]),
      ],
      nicknames,
      nameOf: store.namesIn(guild.id),
      search: (question, standalone) =>
        searchMessages(
          {
            store,
            guildId: guild.id,
            channelIds: searchableChannels(guild, store, ageRestricted),
            relatedTerms,
          },
          question,
          standalone,
        ),
    };
  } catch (err) {
    console.error("Search: unavailable for this message:", err);
    return undefined;
  }
};
