/** One indexed message. Text is as Discord sent it, mentions included. */
export type StoredMessage = {
  id: string;
  guildId: string;
  channelId: string;
  authorId: string;
  /** Who this message replied to, if it was a reply. */
  replyToId: string | null;
  /** When it was sent, in milliseconds. */
  ts: number;
  text: string;
};

/** A few consecutive messages from one channel: the unit that is searched. */
export type Chunk = {
  id: number;
  channelId: string;
  messageIds: string[];
};

/** The parts of a raw Discord message the index reads. */
export type RawMessage = {
  id: string;
  channel_id: string;
  guild_id?: string;
  type?: number;
  content?: string;
  timestamp?: string;
  webhook_id?: string;
  author?: RawUser;
  member?: { nick?: string | null };
  mentions?: RawUser[];
  referenced_message?: { author?: RawUser } | null;
};

export type RawUser = {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
};
