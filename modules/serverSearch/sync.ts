import {
  DiscordAPIError,
  Routes,
  type Client,
  type Guild,
  type GuildBasedChannel,
} from "discord.js";
import { snowflakeAt, snowflakeTime, toStoredMessage } from "./chunks";
import type { SearchStore } from "./store";
import type { RawMessage, StoredMessage } from "./types";
import { isPublicChannel } from "./visibility";

const PAGE = 100;

/** Reads up to 100 messages, newest first. discord.js waits out rate limits. */
const fetchPage = async (
  client: Client,
  channelId: string,
  before?: string,
): Promise<RawMessage[]> =>
  (await client.rest.get(Routes.channelMessages(channelId), {
    query: new URLSearchParams({
      limit: String(PAGE),
      ...(before ? { before } : {}),
    }),
  })) as RawMessage[];

/** Notes everyone a message names, so they can be written by name later. */
export const rememberPeople = (
  store: SearchStore,
  guildId: string,
  raw: RawMessage,
) => {
  if (raw.author && !raw.webhook_id) {
    // Only live messages say what the nickname is, or that there isn't one.
    if (raw.member) store.rememberUser(guildId, raw.author, raw.member.nick);
  }
};

/** Everyone's current name in the server, nicknames included. */
export const syncPeople = async (guild: Guild, store: SearchStore) => {
  const members = await guild.members.fetch();
  for (const { user, nickname } of members.values()) {
    if (user.bot) continue;
    store.rememberUser(
      guild.id,
      { id: user.id, username: user.username, global_name: user.globalName },
      nickname,
    );
  }
};

/** Every channel and public thread anyone in the server can read. */
export const listPublicChannels = async (
  guild: Guild,
): Promise<GuildBasedChannel[]> => {
  const channels = [...(await guild.channels.fetch()).values()].filter(
    (channel) => !!channel && isPublicChannel(channel),
  ) as GuildBasedChannel[];

  const threads = [
    ...(await guild.channels.fetchActiveThreads()).threads.values(),
  ].filter(isPublicChannel) as GuildBasedChannel[];

  for (const channel of channels) {
    if (!("threads" in channel)) continue;
    let before: Date | undefined;
    for (;;) {
      const page = await channel.threads
        .fetchArchived({ type: "public", limit: PAGE, before })
        .catch((err) => {
          console.error(`Search: no archived threads for ${channel.id}:`, err);
          return null;
        });
      if (!page?.threads.size) break;
      threads.push(...page.threads.values());
      const oldest = page.threads.last()?.archivedAt;
      if (!page.hasMore || !oldest) break;
      before = oldest;
    }
  }

  // Voice channels hold chat too. Forums and categories hold only threads.
  const seen = new Set<string>();
  return [...channels.filter((c) => c.isTextBased()), ...threads].filter(
    ({ id }) => !seen.has(id) && seen.add(id),
  );
};

const storable = (raws: RawMessage[], guildId: string): StoredMessage[] =>
  raws.flatMap((raw) => toStoredMessage(raw, guildId) ?? []);

/** Fini can see that a channel exists without being allowed to read it. */
const isNoAccess = (err: unknown) =>
  err instanceof DiscordAPIError && (err.status === 403 || err.status === 404);

/**
 * Reads a channel's history back to a date. Progress is saved after every
 * page, so a stopped import carries on, and asking for an earlier date later
 * continues from where the last one ended.
 * @returns How many messages were read
 */
export const importChannel = async (
  client: Client,
  store: SearchStore,
  guildId: string,
  channelId: string,
  since: number,
): Promise<number> => {
  let read = 0;
  let { cursor, exhausted } = store.progress(channelId);

  while (!exhausted && (!cursor || snowflakeTime(cursor) > since)) {
    let page: RawMessage[];
    try {
      page = await fetchPage(client, channelId, cursor ?? undefined);
    } catch (err) {
      if (!isNoAccess(err)) throw err;
      console.log(`Search: skipping channel ${channelId}, Fini can't read it`);
      return read;
    }
    const wanted = page.filter(({ id }) => snowflakeTime(id) >= since);
    store.save(storable(wanted, guildId));
    read += wanted.length;

    /*
     * Past the date, the cursor stops at the date itself, not the page's end:
     * the messages between the two were read but not kept, and a later, longer
     * import has to read them again.
     */
    if (wanted.length < page.length) {
      cursor = snowflakeAt(since);
    } else {
      exhausted = page.length < PAGE;
      cursor = page.at(-1)?.id ?? cursor;
    }
    store.setProgress(channelId, { cursor, exhausted });
    if (wanted.length < page.length) break;
  }
  return read;
};

/**
 * Brings a channel's recent messages in line with Discord: adds what was
 * missed while Fini was off, and removes what was deleted or edited away.
 */
export const refreshChannel = async (
  client: Client,
  store: SearchStore,
  guildId: string,
  channelId: string,
  since: number,
) => {
  const raws: RawMessage[] = [];
  let before: string | undefined;
  try {
    for (;;) {
      const page = await fetchPage(client, channelId, before);
      raws.push(...page.filter(({ id }) => snowflakeTime(id) >= since));
      before = page.at(-1)?.id;
      if (!before || page.length < PAGE || snowflakeTime(before) < since) break;
    }
  } catch (err) {
    if (isNoAccess(err)) return;
    throw err;
  }
  if (!raws.length) return;

  const messages = storable(raws, guildId);
  store.save(messages);

  // Anything newer than the first page arrived while this was running, and
  // isn't missing.
  const newest = BigInt(raws[0].id);
  const kept = new Set(messages.map(({ id }) => id));
  store.remove(
    store
      .idsSince(channelId, since)
      .filter((id) => !kept.has(id) && BigInt(id) <= newest),
  );
};

/** Forgets channels that were deleted or are no longer open to everyone. */
export const pruneChannels = (guild: Guild, store: SearchStore) => {
  // During a Discord outage nothing is in the cache, which isn't a deletion.
  if (!guild.available || !guild.channels.cache.size) return;
  for (const { id, parentId } of store.channels(guild.id)) {
    const channel = guild.channels.cache.get(parentId ?? id);
    if (!channel || !isPublicChannel(channel)) store.removeChannel(id);
  }
};
