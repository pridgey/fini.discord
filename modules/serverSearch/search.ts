import { daysAgo, messageLine } from "./chunks";
import { embedQuery } from "./embed";
import type { SearchStore } from "./store";
import type { Chunk, StoredMessage } from "./types";

/**
 * How many messages each way of searching adds. Kept as separate lists rather
 * than one blended ranking: each finds things the other ranks far down, and
 * blending pushed those out of reach.
 *
 * Counted in messages, not pieces, because a piece can be one line. Asked how
 * someone's garden was going, seven pieces were mostly "me in the garden"
 * and left no room for the ones that said.
 */
const BY_MEANING = 20;
const BY_KEYWORD = 16;

/** Room kept for recent chat, which is what most questions are about. */
const BY_RECENT_MEANING = 12;
const RECENT_DAYS = 60;

/** Pieces fetched to fill those from. */
const CANDIDATES = 32;

/** Longer than this says nothing more to the model about who said what. */
const EXCERPT_CHARS = 300;

/** Too common in questions to be worth matching on. */
const STOP_WORDS = new Set(
  "a about an and any anyone are as asked at be been but by can could did do does doing else ever fini for from get give gave had has have he her hey him his how i if in is it its just know last like me my of on or our said say says she so someone talk talked talking tell that the their them there they thing this time to told up us was we were what when where which who whos whose why will with would you your".split(
    " ",
  ),
);

export type SearchContext = {
  store: SearchStore;
  guildId: string;
  /** Already checked: only channels this answer may draw on. */
  channelIds: string[];
};

export type SearchResult = {
  /** Every message found, in the order the model sees them; [1] is the first. */
  messages: StoredMessage[];
  /** The conversations as text, numbered and dated. */
  excerpts: string;
  /** The first message of the closest pieces, for when there's no model to answer. */
  closest: StoredMessage[];
  /** The question with its references filled in, when that differed. */
  standalone?: string;
};

/** The words of a question worth matching, with people's other names added. */
export const keywords = (
  question: string,
  nicknames: { nickname: string; name: string }[],
): string[] => {
  const words = (text: string) =>
    text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const asked = words(question);

  const found = asked.flatMap((word) => {
    // "sam's" splits into "sam" and "s".
    if (word === "s" || STOP_WORDS.has(word)) return [];
    const person = nicknames.find(
      ({ nickname }) => nickname.toLowerCase() === word,
    );
    return person ? [word, ...words(person.name)] : [word];
  });
  return [...new Set(found)];
};

/** The best pieces, up to a number of messages. */
export const takeMessages = (chunks: Chunk[], budget: number): Chunk[] => {
  const seen = new Set<string>();
  return chunks.filter(({ messageIds }) => {
    if (seen.size >= budget) return false;
    messageIds.forEach((id) => seen.add(id));
    return true;
  });
};

/** Lays the pieces out as dated conversations, dropping what overlaps. */
export const buildExcerpts = (
  chunks: Chunk[],
  store: Pick<SearchStore, "byIds">,
  nameOf: (userId: string) => string,
): Pick<SearchResult, "messages" | "excerpts"> => {
  const seen = new Set<string>();
  const messages: StoredMessage[] = [];

  const conversations = chunks
    .map((chunk) => store.byIds(chunk.messageIds))
    .filter((group) => group.length)
    .sort((a, b) => a[0].ts - b[0].ts)
    .flatMap((group) => {
      const fresh = group.filter(({ id }) => !seen.has(id) && seen.add(id));
      if (!fresh.length) return [];
      const lines = fresh.map((message) => {
        messages.push(message);
        return `[${messages.length}] ${messageLine(message, nameOf, EXCERPT_CHARS)}`;
      });
      return [`--- ${formatDate(fresh[0].ts)} ---\n${lines.join("\n")}`];
    });

  return { messages, excerpts: conversations.join("\n\n") };
};

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: process.env.BOT_TIMEZONE || undefined,
});

export const formatDate = (ts: number): string => dateFormat.format(ts);

/**
 * Finds the conversations most likely to answer a question, by meaning and by
 * keyword. If the embedding server is down, keywords alone still work.
 * @param question What was asked, in the asker's own words
 * @param standalone The same question with its references filled in, for one
 *   like "who was that?" that means nothing without the chat before it
 */
export const searchMessages = async (
  { store, guildId, channelIds }: SearchContext,
  question: string,
  standalone = question,
): Promise<SearchResult> => {
  const nameOf = store.namesIn(guildId);
  const queries = [...new Set([question.trim(), standalone.trim()])].filter(
    Boolean,
  );

  const lists = (
    await Promise.all(
      queries.map(async (query) => {
        try {
          const vector = await embedQuery(query);
          return [
            takeMessages(
              store.nearest(vector, channelIds, CANDIDATES),
              BY_MEANING,
            ),
            takeMessages(
              store.nearest(
                vector,
                channelIds,
                CANDIDATES,
                daysAgo(RECENT_DAYS),
              ),
              BY_RECENT_MEANING,
            ),
          ];
        } catch (err) {
          console.error("Search: matching by keyword only:", err);
          return [];
        }
      }),
    )
  ).flat();
  const nicknames = store.nicknames(guildId);
  for (const query of queries) {
    lists.push(
      takeMessages(
        store.matching(keywords(query, nicknames), channelIds, CANDIDATES),
        BY_KEYWORD,
      ),
    );
  }

  const chunks = [
    ...new Map(lists.flat().map((chunk) => [chunk.id, chunk])).values(),
  ];
  return {
    standalone: queries[1],
    ...buildExcerpts(chunks, store, nameOf),
    closest: chunks
      .slice(0, 3)
      .flatMap(({ messageIds }) => store.byIds(messageIds.slice(0, 1))),
  };
};
