/**
 * Settings for searching a server's message history. See README.md.
 *
 * Everything here has a default, but nothing is indexed or searched unless a
 * server is listed.
 */

/**
 * The servers whose messages are indexed. A beta, so only one by default.
 * Override with a comma separated list, or an empty value to turn it off.
 */
export const searchServers = (): string[] =>
  (process.env.SERVER_SEARCH_GUILD_IDS ?? process.env.GEKIN_SERVERID ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

/** Whether a server's messages are indexed and searchable. */
export const isSearchEnabled = (guildId: string | null | undefined): boolean =>
  !!guildId && searchServers().includes(guildId);

/** Holds copies of people's messages: gitignored, and never leaves this machine. */
export const SEARCH_DB_PATH =
  process.env.SERVER_SEARCH_DB || "search_data/search.sqlite";

/** The llama.cpp server running EmbeddingGemma, started by `npm start`. */
export const EMBED_API_URL =
  process.env.EMBED_API_URL || "http://127.0.0.1:8193";

export const DAY_MS = 24 * 60 * 60 * 1000;
