import type { Client } from "discord.js";
import { daysAgo, toStoredMessage } from "./chunks";
import { DAY_MS, isSearchEnabled, searchServers } from "./config";
import { embedWaiting } from "./embed";
import { searchStore, type SearchStore } from "./store";
import {
  listPublicChannels,
  pruneChannels,
  refreshChannel,
  rememberPeople,
  syncPeople,
} from "./sync";
import type { RawMessage } from "./types";
import { isPublicChannel } from "./visibility";

const EMBED_EVERY_MS = 60_000;

/** Pieces to embed per minute, so a backlog can't hog the processor. */
const EMBED_PER_ROUND = 64;

/** How far back to look for edits and deletions made while Fini was off. */
const REFRESH_DAYS = 3;

export const lastRefreshKey = (guildId: string) => `last_refresh:${guildId}`;

/** An event exactly as Discord sent it. */
export type GatewayPacket = { t?: string | null; d?: unknown };

/**
 * Applies one Discord event to the index.
 *
 * Works from raw events because discord.js only reports edits and deletions of
 * messages it has in memory, which after a restart is none of them.
 * @param isPublic Whether everyone in the server can read a channel; undefined
 *   when the channel isn't known
 */
export const applyEvent = (
  { t, d }: GatewayPacket,
  store: SearchStore,
  isPublic: (
    guildId: string,
    channelId: string,
  ) => { parentId: string | null } | undefined,
) => {
  const data = d as RawMessage & { ids?: string[]; parent_id?: string };
  if (!isSearchEnabled(data?.guild_id)) return;
  const guildId = data.guild_id!;

  switch (t) {
    case "MESSAGE_CREATE":
    case "MESSAGE_UPDATE": {
      // An update that only adds a link preview has nothing to index.
      if (data.content === undefined) return;
      const message = toStoredMessage(data, guildId);
      if (!message) {
        if (t === "MESSAGE_UPDATE") store.remove([data.id]);
        return;
      }
      const channel = isPublic(guildId, data.channel_id);
      if (!channel) return;
      rememberPeople(store, guildId, data);
      store.rememberChannel(guildId, data.channel_id, channel.parentId);
      store.save([message]);
      return;
    }
    case "MESSAGE_DELETE":
      return store.remove([data.id]);
    case "MESSAGE_DELETE_BULK":
      return store.remove(data.ids ?? []);
    case "CHANNEL_DELETE":
    case "THREAD_DELETE":
      return store.removeChannel(data.id);
  }
};

const refreshServer = async (client: Client, guildId: string) => {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return;
  const store = searchStore();
  const started = Date.now();

  await syncPeople(guild, store);
  const channels = await listPublicChannels(guild);
  pruneChannels(guild, store);

  // Never imported means nothing to catch up on: see the import script.
  const last = Number(store.getMeta(lastRefreshKey(guildId)));
  if (!last) return;

  const since = Math.min(last, daysAgo(REFRESH_DAYS));
  for (const channel of channels) {
    store.rememberChannel(
      guildId,
      channel.id,
      channel.isThread() ? channel.parentId : null,
    );
    // Quiet since then, going by its newest message, so nothing to read.
    const newest = "lastMessageId" in channel && channel.lastMessageId;
    if (newest && Number(BigInt(newest) >> 22n) + 1420070400000 < since) {
      continue;
    }
    await refreshChannel(client, store, guildId, channel.id, since);
  }
  store.setMeta(lastRefreshKey(guildId), String(started));
  console.log(
    `Search: refreshed ${channels.length} channels in ${Date.now() - started}ms`,
  );
};

/** Keeps the index current while the bot runs. Does nothing with no servers set. */
export const startServerSearch = (client: Client) => {
  if (!searchServers().length) return;
  const store = searchStore();

  client.on("raw" as never, (packet: GatewayPacket) => {
    try {
      applyEvent(packet, store, (guildId, channelId) => {
        const channel = client.guilds.cache
          .get(guildId)
          ?.channels.cache.get(channelId);
        return channel && isPublicChannel(channel)
          ? { parentId: channel.isThread() ? channel.parentId : null }
          : undefined;
      });
    } catch (err) {
      console.error("Search: could not index an event:", err);
    }
  });

  const refreshAll = async () => {
    for (const guildId of searchServers()) {
      await refreshServer(client, guildId).catch((err) =>
        console.error("Search: refresh failed:", err),
      );
    }
  };
  void refreshAll();
  setInterval(() => void refreshAll(), DAY_MS);

  let embedding = false;
  let serverWasDown = false;
  setInterval(async () => {
    if (embedding) return;
    embedding = true;
    try {
      await embedWaiting(store, EMBED_PER_ROUND);
      serverWasDown = false;
    } catch (err) {
      // Said once, not every minute. Pieces wait, and are done when it's back.
      if (!serverWasDown) console.error("Search: embedding failed:", err);
      serverWasDown = true;
    } finally {
      embedding = false;
    }
  }, EMBED_EVERY_MS);
};
