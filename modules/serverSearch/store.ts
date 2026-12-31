import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CONVERSATION_GAP_MS, messageLine, splitIntoChunks } from "./chunks";
import { SEARCH_DB_PATH } from "./config";
import type { PersonName } from "./speakers";
import type { Chunk, RawUser, StoredMessage } from "./types";

type MessageRow = {
  id: string;
  guild_id: string;
  channel_id: string;
  author_id: string;
  reply_to_id: string | null;
  ts: number;
  text: string;
};

const fromRow = (row: MessageRow): StoredMessage => ({
  id: row.id,
  guildId: row.guild_id,
  channelId: row.channel_id,
  authorId: row.author_id,
  replyToId: row.reply_to_id,
  ts: row.ts,
  text: row.text,
});

export type ChannelProgress = {
  /** The oldest message reached so far; importing carries on from before it. */
  cursor: string | null;
  /** The channel's first message has been reached. */
  exhausted: boolean;
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL, reply_to_id TEXT, ts INTEGER NOT NULL, text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_by_channel ON messages (channel_id, ts);
  CREATE INDEX IF NOT EXISTS messages_by_author ON messages (author_id);
  CREATE TABLE IF NOT EXISTS chunks (
    id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL,
    message_ids TEXT NOT NULL, text TEXT NOT NULL, vector BLOB
  );
  CREATE INDEX IF NOT EXISTS chunks_by_channel ON chunks (channel_id, start_ts);
  CREATE INDEX IF NOT EXISTS chunks_waiting ON chunks (id) WHERE vector IS NULL;
  CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5 (text, tokenize = 'porter unicode61');
  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, parent_id TEXT,
    cursor TEXT, exhausted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS users (
    guild_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, nick TEXT,
    PRIMARY KEY (guild_id, id)
  );
  CREATE TABLE IF NOT EXISTS nicknames (
    guild_id TEXT NOT NULL, nickname TEXT NOT NULL COLLATE NOCASE, user_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, nickname)
  );
  CREATE TABLE IF NOT EXISTS opt_outs (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/**
 * Limits a search to pieces with a message from one of the given people. Takes
 * a JSON list of their ids, or null for everyone.
 */
const BY_AUTHORS = `(?3 IS NULL OR chunks.id IN (
  SELECT piece.id FROM chunks piece, json_each(piece.message_ids) said
  JOIN messages ON messages.id = said.value
  WHERE messages.author_id IN (SELECT value FROM json_each(?3))))`;

const authorList = (authorIds?: string[]) =>
  authorIds?.length ? JSON.stringify(authorIds) : null;

/**
 * The index on disk: messages, the searchable pieces made from them, and who
 * has opted out. A file of its own rather than Pocketbase, which has neither
 * full text search nor vectors, and whose backups shouldn't carry a copy of
 * the server's chat.
 */
export class SearchStore {
  private db: Database;

  constructor(path: string = SEARCH_DB_PATH) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    this.db = new Database(path, { create: true });
    // The import script and the bot can have it open at the same time.
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 10000");
    // Deleted messages are overwritten on disk, not just unlinked.
    this.db.run("PRAGMA secure_delete = ON");
    this.db.run(SCHEMA);
  }

  close() {
    this.db.close();
  }

  // #region People

  /**
   * Goes by the account's name, not the server nickname. Nicknames are often
   * decorated beyond recognition, and the model lost track of who someone was
   * when theirs was all symbols. They still count as another name for them.
   */
  rememberUser(guildId: string, user: RawUser, nick?: string | null) {
    this.db.run(
      `INSERT INTO users VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET name = excluded.name, nick = excluded.nick`,
      [guildId, user.id, user.global_name || user.username, nick || null],
    );
  }

  /** A lookup from user id to the name they go by. */
  namesIn(guildId: string): (userId: string) => string {
    const rows = this.db
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM users WHERE guild_id = ?",
      )
      .all(guildId);
    const names = new Map(rows.map((row) => [row.id, row.name]));
    return (userId) => names.get(userId) ?? "someone";
  }

  memberNames(guildId: string): string[] {
    return this.db
      .query<{ name: string }, [string]>(
        "SELECT name FROM users WHERE guild_id = ? ORDER BY name",
      )
      .all(guildId)
      .map(({ name }) => name);
  }

  /** What else people are called, as nickname and the name they go by. */
  nicknames(guildId: string): { nickname: string; name: string }[] {
    return this.db
      .query<{ nickname: string; name: string }, [string]>(
        `SELECT nickname, name FROM nicknames
         JOIN users ON users.id = user_id AND users.guild_id = nicknames.guild_id
         WHERE nicknames.guild_id = ?1
         UNION SELECT nick, name FROM users
         WHERE guild_id = ?1 AND nick IS NOT NULL AND nick <> name COLLATE NOCASE
         ORDER BY 1`,
      )
      .all(guildId)
      .filter(({ nickname }) => /\p{L}{3}/u.test(nickname));
  }

  /** Every name people go by, with whose it is. */
  names(guildId: string): PersonName[] {
    return this.db
      .query<PersonName, [string]>(
        `SELECT id, name FROM users WHERE guild_id = ?1
         UNION SELECT id, nick FROM users WHERE guild_id = ?1 AND nick IS NOT NULL
         UNION SELECT user_id, nickname FROM nicknames WHERE guild_id = ?1`,
      )
      .all(guildId);
  }

  setNickname(guildId: string, nickname: string, user: RawUser) {
    this.db.run("INSERT OR IGNORE INTO users VALUES (?, ?, ?, NULL)", [
      guildId,
      user.id,
      user.global_name || user.username,
    ]);
    this.db.run("INSERT OR REPLACE INTO nicknames VALUES (?, ?, ?)", [
      guildId,
      nickname,
      user.id,
    ]);
  }

  removeNickname(guildId: string, nickname: string): boolean {
    return (
      this.db.run("DELETE FROM nicknames WHERE guild_id = ? AND nickname = ?", [
        guildId,
        nickname,
      ]).changes > 0
    );
  }

  hasOptedOut(guildId: string, userId: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM opt_outs WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId);
  }

  /** Stops indexing someone and deletes everything of theirs already stored. */
  optOut(guildId: string, userId: string): number {
    return this.db.transaction(() => {
      this.db.run("INSERT OR IGNORE INTO opt_outs VALUES (?, ?)", [
        guildId,
        userId,
      ]);
      const ids = this.db
        .query<{ id: string }, [string, string]>(
          "SELECT id FROM messages WHERE guild_id = ? AND author_id = ?",
        )
        .all(guildId, userId)
        .map((row) => row.id);
      this.remove(ids);
      return ids.length;
    })();
  }

  optIn(guildId: string, userId: string) {
    this.db.run("DELETE FROM opt_outs WHERE guild_id = ? AND user_id = ?", [
      guildId,
      userId,
    ]);
  }

  // #endregion

  // #region Messages

  /** Adds or updates messages, and rebuilds the pieces they belong to. */
  save(messages: StoredMessage[]) {
    this.db.transaction(() => {
      const changed: StoredMessage[] = [];
      for (const message of messages) {
        if (this.hasOptedOut(message.guildId, message.authorId)) continue;
        const { changes } = this.db.run(
          `INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET text = excluded.text WHERE text <> excluded.text`,
          [
            message.id,
            message.guildId,
            message.channelId,
            message.authorId,
            message.replyToId,
            message.ts,
            message.text,
          ],
        );
        if (changes) changed.push(message);
      }
      this.rebuildAround(changed);
    })();
  }

  /** Deletes messages, and rebuilds the pieces they were in without them. */
  remove(ids: string[]) {
    this.db.transaction(() => {
      const found = this.byIds(ids);
      for (const { id } of found) {
        this.db.run("DELETE FROM messages WHERE id = ?", [id]);
      }
      this.rebuildAround(found);
    })();
  }

  removeChannel(channelId: string) {
    this.db.transaction(() => {
      const channels = this.db
        .query<{ id: string }, [string, string]>(
          "SELECT id FROM channels WHERE id = ? OR parent_id = ?",
        )
        .all(channelId, channelId)
        .map((row) => row.id);
      for (const id of new Set([channelId, ...channels])) {
        this.db.run("DELETE FROM messages WHERE channel_id = ?", [id]);
        this.dropChunks(id, 0, Number.MAX_SAFE_INTEGER);
        this.db.run("DELETE FROM channels WHERE id = ?", [id]);
      }
    })();
  }

  byIds(ids: string[]): StoredMessage[] {
    const query = this.db.query<MessageRow, [string]>(
      "SELECT * FROM messages WHERE id = ?",
    );
    return ids.flatMap((id) => {
      const row = query.get(id);
      return row ? [fromRow(row)] : [];
    });
  }

  idsSince(channelId: string, ts: number): string[] {
    return this.db
      .query<{ id: string }, [string, number]>(
        "SELECT id FROM messages WHERE channel_id = ? AND ts >= ?",
      )
      .all(channelId, ts)
      .map((row) => row.id);
  }

  countMessages(guildId: string): { count: number; oldest: number | null } {
    return this.db
      .query<{ count: number; oldest: number | null }, [string]>(
        "SELECT count(*) count, min(ts) oldest FROM messages WHERE guild_id = ?",
      )
      .get(guildId)!;
  }

  // #endregion

  // #region Channels and progress

  rememberChannel(guildId: string, id: string, parentId: string | null) {
    this.db.run(
      `INSERT INTO channels (id, guild_id, parent_id) VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET parent_id = excluded.parent_id`,
      [id, guildId, parentId],
    );
  }

  channels(guildId: string): { id: string; parentId: string | null }[] {
    return this.db
      .query<{ id: string; parentId: string | null }, [string]>(
        "SELECT id, parent_id parentId FROM channels WHERE guild_id = ?",
      )
      .all(guildId);
  }

  progress(channelId: string): ChannelProgress {
    const row = this.db
      .query<{ cursor: string | null; exhausted: number }, [string]>(
        "SELECT cursor, exhausted FROM channels WHERE id = ?",
      )
      .get(channelId);
    return { cursor: row?.cursor ?? null, exhausted: !!row?.exhausted };
  }

  setProgress(channelId: string, { cursor, exhausted }: ChannelProgress) {
    this.db.run("UPDATE channels SET cursor = ?, exhausted = ? WHERE id = ?", [
      cursor,
      exhausted ? 1 : 0,
      channelId,
    ]);
  }

  getMeta(key: string): string | null {
    return (
      this.db
        .query<{ value: string }, [string]>(
          "SELECT value FROM meta WHERE key = ?",
        )
        .get(key)?.value ?? null
    );
  }

  setMeta(key: string, value: string) {
    this.db.run("INSERT OR REPLACE INTO meta VALUES (?, ?)", [key, value]);
  }

  // #endregion

  // #region Pieces

  /**
   * Remakes the pieces for every conversation touching these messages.
   *
   * Walks out from each message to the quiet spells either side, so a message
   * that joins two conversations, or one whose deletion splits one, is handled
   * the same way as an ordinary new message.
   */
  private rebuildAround(messages: StoredMessage[]) {
    const byChannel = Map.groupBy(messages, (message) => message.channelId);

    for (const [channelId, changed] of byChannel) {
      changed.sort((a, b) => a.ts - b.ts);
      let rebuiltTo = -Infinity;
      for (const { ts, guildId } of changed) {
        if (ts <= rebuiltTo) continue;
        const from = this.conversationEdge(channelId, ts, "back");
        const to = this.conversationEdge(channelId, ts, "forward");
        this.rebuildRange(guildId, channelId, from, to);
        rebuiltTo = to;
      }
    }
  }

  /** Remakes every piece, for when how they're written has changed. */
  rebuildAll(guildId: string) {
    this.db.transaction(() => {
      for (const { id } of this.channels(guildId)) {
        this.rebuildRange(guildId, id, 0, Number.MAX_SAFE_INTEGER);
      }
    })();
  }

  /** The last message before a quiet spell, going one way from a moment. */
  private conversationEdge(
    channelId: string,
    from: number,
    direction: "back" | "forward",
  ): number {
    // The nearest message not yet passed. One at a time, since bun can't reuse
    // a query that was left partway through.
    const query = this.db.query<{ ts: number | null }, [string, number]>(
      direction === "back"
        ? "SELECT max(ts) ts FROM messages WHERE channel_id = ? AND ts < ?"
        : "SELECT min(ts) ts FROM messages WHERE channel_id = ? AND ts > ?",
    );
    let edge = from;
    for (;;) {
      const next = query.get(channelId, edge)?.ts;
      if (!next || Math.abs(next - edge) > CONVERSATION_GAP_MS) return edge;
      edge = next;
    }
  }

  private rebuildRange(
    guildId: string,
    channelId: string,
    from: number,
    to: number,
  ) {
    // Most pieces come back word for word, and keep their vector.
    const vectors = this.dropChunks(channelId, from, to);
    const nameOf = this.namesIn(guildId);
    const messages = this.db
      .query<MessageRow, [string, number, number]>(
        "SELECT * FROM messages WHERE channel_id = ? AND ts BETWEEN ? AND ? ORDER BY ts, id",
      )
      .all(channelId, from, to)
      .map(fromRow);

    for (const chunk of splitIntoChunks(messages)) {
      const text = chunk.map((m) => messageLine(m, nameOf)).join("\n");
      const { lastInsertRowid } = this.db.run(
        `INSERT INTO chunks (guild_id, channel_id, start_ts, end_ts, message_ids, text, vector)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          guildId,
          channelId,
          chunk[0].ts,
          chunk[chunk.length - 1].ts,
          JSON.stringify(chunk.map((m) => m.id)),
          text,
          vectors.get(text) ?? null,
        ],
      );
      // Keywords see whole messages; only the vector reads the short version.
      this.db.run("INSERT INTO chunks_fts (rowid, text) VALUES (?, ?)", [
        lastInsertRowid,
        chunk.map((m) => messageLine(m, nameOf, Infinity)).join("\n"),
      ]);
    }
  }

  /** Deletes a channel's pieces in a time range, returning their vectors by text. */
  private dropChunks(
    channelId: string,
    from: number,
    to: number,
  ): Map<string, Uint8Array> {
    const rows = this.db
      .query<
        { id: number; text: string; vector: Uint8Array | null },
        [string, number, number]
      >(
        "SELECT id, text, vector FROM chunks WHERE channel_id = ? AND start_ts <= ? AND end_ts >= ?",
      )
      .all(channelId, to, from);
    const vectors = new Map<string, Uint8Array>();
    for (const { id, text, vector } of rows) {
      if (vector) vectors.set(text, vector);
      this.db.run("DELETE FROM chunks WHERE id = ?", [id]);
      this.db.run("DELETE FROM chunks_fts WHERE rowid = ?", [id]);
    }
    return vectors;
  }

  /** Pieces that still need a vector, newest first. */
  waiting(limit: number): { id: number; text: string }[] {
    return this.db
      .query<{ id: number; text: string }, [number]>(
        "SELECT id, text FROM chunks WHERE vector IS NULL ORDER BY end_ts DESC LIMIT ?",
      )
      .all(limit);
  }

  countWaiting(): number {
    return this.db
      .query<{ n: number }, []>(
        "SELECT count(*) n FROM chunks WHERE vector IS NULL",
      )
      .get()!.n;
  }

  /** The text is checked too: the piece may have been remade in the meantime. */
  setVector(id: number, text: string, vector: Float32Array) {
    this.db.run("UPDATE chunks SET vector = ? WHERE id = ? AND text = ?", [
      new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
      id,
      text,
    ]);
  }

  // #endregion

  // #region Searching

  private toChunk(row: {
    id: number;
    channel_id: string;
    message_ids: string;
  }) {
    return {
      id: row.id,
      channelId: row.channel_id,
      messageIds: JSON.parse(row.message_ids) as string[],
    };
  }

  /**
   * The pieces closest in meaning, best first.
   * @param since Only pieces from after this time
   * @param authorIds Only pieces these people wrote some of; empty for anyone
   */
  nearest(
    query: Float32Array,
    channelIds: string[],
    limit: number,
    since = 0,
    authorIds?: string[],
  ): Chunk[] {
    const rows = this.db
      .query<
        { id: number; vector: Uint8Array },
        [number, string, string | null]
      >(
        `SELECT id, vector FROM chunks WHERE vector IS NOT NULL
         AND end_ts >= ?1 AND channel_id IN (SELECT value FROM json_each(?2))
         AND ${BY_AUTHORS}`,
      )
      .iterate(since, JSON.stringify(channelIds), authorList(authorIds));

    const scored: { id: number; score: number }[] = [];
    for (const { id, vector } of rows) {
      const values = new Float32Array(vector.slice().buffer);
      let score = 0;
      for (let i = 0; i < query.length; i++) score += query[i] * values[i];
      scored.push({ id, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return this.chunksById(scored.slice(0, limit).map(({ id }) => id));
  }

  /**
   * The pieces sharing the rarest words, best first.
   * @param authorIds Only pieces these people wrote some of; empty for anyone
   */
  matching(
    words: string[],
    channelIds: string[],
    limit: number,
    authorIds?: string[],
  ): Chunk[] {
    if (!words.length) return [];
    const match = words
      .map((word) => `"${word.replaceAll('"', '""')}"`)
      .join(" OR ");
    return this.db
      .query<
        { id: number; channel_id: string; message_ids: string },
        [string, string, string | null, number]
      >(
        `SELECT chunks.id, channel_id, message_ids FROM chunks_fts
         JOIN chunks ON chunks.id = chunks_fts.rowid
         WHERE chunks_fts MATCH ?1 AND channel_id IN (SELECT value FROM json_each(?2))
         AND ${BY_AUTHORS}
         ORDER BY bm25(chunks_fts) LIMIT ?4`,
      )
      .all(match, JSON.stringify(channelIds), authorList(authorIds), limit)
      .map(this.toChunk);
  }

  private chunksById(ids: number[]): Chunk[] {
    const query = this.db.query<
      { id: number; channel_id: string; message_ids: string },
      [number]
    >("SELECT id, channel_id, message_ids FROM chunks WHERE id = ?");
    return ids.flatMap((id) => {
      const row = query.get(id);
      return row ? [this.toChunk(row)] : [];
    });
  }

  // #endregion
}

let shared: SearchStore | undefined;

/** The one store this process uses, opened the first time it's needed. */
export const searchStore = (): SearchStore => (shared ??= new SearchStore());
