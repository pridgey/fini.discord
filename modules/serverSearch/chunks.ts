import { DAY_MS } from "./config";
import type { RawMessage, StoredMessage } from "./types";

/**
 * How messages become the pieces that are searched.
 *
 * Single chat messages are too short to search by meaning: "What do you need
 * it for?" says nothing alone. So each piece is up to eight messages in a row,
 * overlapping by three so an exchange isn't cut in half.
 */
export const CHUNK_MESSAGES = 8;
export const CHUNK_STEP = 5;

/** A quiet spell this long ends a conversation; pieces never span one. */
export const CONVERSATION_GAP_MS = 30 * 60 * 1000;

/** Enough of a long message to place its topic without drowning the others. */
const EMBED_MESSAGE_CHARS = 400;

/** Discord's message types people write themselves: ordinary, and a reply. */
const WRITTEN_TYPES = new Set([0, 19]);

/**
 * Turns a raw Discord message into what is stored, or null for one that
 * shouldn't be: bots, system notices, posts with no text, and questions to
 * Fini - which would otherwise be the best match for the next person's
 * question about the same thing.
 */
export const toStoredMessage = (
  raw: RawMessage,
  guildId: string,
): StoredMessage | null => {
  const text = raw.content?.trim();
  if (!text || !raw.author || !raw.timestamp) return null;
  if (raw.author.bot || raw.webhook_id) return null;
  if (!WRITTEN_TYPES.has(raw.type ?? 0)) return null;
  if (/^hey fini/i.test(text)) return null;

  return {
    id: raw.id,
    guildId,
    channelId: raw.channel_id,
    authorId: raw.author.id,
    replyToId: raw.referenced_message?.author?.id ?? null,
    ts: Date.parse(raw.timestamp),
    text,
  };
};

/** Replaces Discord's markup with what a reader would see. */
export const readableText = (
  text: string,
  nameOf: (userId: string) => string,
): string =>
  text
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${nameOf(id)}`)
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<[#@]&?\d+>/g, "")
    .replace(/https?:\/\/\S+/g, "[link]");

/** One message as a line of a conversation. */
export const messageLine = (
  message: StoredMessage,
  nameOf: (userId: string) => string,
  maxChars = EMBED_MESSAGE_CHARS,
): string => {
  const reply = message.replyToId
    ? ` (replying to ${nameOf(message.replyToId)})`
    : "";
  const text = readableText(message.text, nameOf).slice(0, maxChars);
  return `${nameOf(message.authorId)}${reply}: ${text}`;
};

/**
 * Splits one channel's messages into overlapping pieces.
 * @param messages Oldest first
 */
export const splitIntoChunks = (
  messages: StoredMessage[],
): StoredMessage[][] => {
  const chunks: StoredMessage[][] = [];
  let conversation: StoredMessage[] = [];

  const finish = () => {
    for (let start = 0; start < conversation.length; start += CHUNK_STEP) {
      chunks.push(conversation.slice(start, start + CHUNK_MESSAGES));
      if (start + CHUNK_MESSAGES >= conversation.length) break;
    }
    conversation = [];
  };

  for (const message of messages) {
    const previous = conversation.at(-1);
    if (previous && message.ts - previous.ts > CONVERSATION_GAP_MS) finish();
    conversation.push(message);
  }
  finish();

  return chunks;
};

const DISCORD_EPOCH = 1420070400000n;

/** The smallest message id possible at a time, for asking Discord "since then". */
export const snowflakeAt = (ts: number): string =>
  ts <= Number(DISCORD_EPOCH)
    ? "0"
    : ((BigInt(Math.floor(ts)) - DISCORD_EPOCH) << 22n).toString();

/** When a message id was created. */
export const snowflakeTime = (id: string): number =>
  Number((BigInt(id) >> 22n) + DISCORD_EPOCH);

export const daysAgo = (days: number, now = Date.now()): number =>
  now - days * DAY_MS;
