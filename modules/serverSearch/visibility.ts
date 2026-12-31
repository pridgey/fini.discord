import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
} from "discord.js";
import type { SearchStore } from "./store";

const READABLE = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
];

/** A thread's parent, which decides who can see it, or the channel itself. */
const permissionChannel = (channel: GuildBasedChannel) =>
  channel.isThread() ? channel.parent : channel;

/**
 * Whether everyone in the server can read a channel. Only these are indexed or
 * searched, because Fini answers out loud: what one person can see, the rest
 * of the channel would read over their shoulder.
 */
export const isPublicChannel = (channel: GuildBasedChannel): boolean =>
  channel.type !== ChannelType.PrivateThread &&
  !!permissionChannel(channel)
    ?.permissionsFor(channel.guild.roles.everyone)
    ?.has(READABLE);

export const isAgeRestricted = (channel: GuildBasedChannel): boolean => {
  const base = permissionChannel(channel);
  return !!base && "nsfw" in base && !!base.nsfw;
};

/**
 * The indexed channels to search, checked against permissions as they are now
 * so a channel made private drops out at once.
 *
 * An archived thread isn't in discord.js's cache, so it goes by its parent.
 * @param includeAgeRestricted True when the question was asked in such a channel
 */
export const searchableChannels = (
  guild: Guild,
  store: SearchStore,
  includeAgeRestricted: boolean,
): string[] =>
  store
    .channels(guild.id)
    .filter(({ id, parentId }) => {
      const channel = guild.channels.cache.get(parentId ?? id);
      return (
        !!channel &&
        isPublicChannel(channel) &&
        (includeAgeRestricted || !isAgeRestricted(channel))
      );
    })
    .map(({ id }) => id);
