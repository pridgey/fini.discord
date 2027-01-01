import { daysAgo, messageLine } from "./chunks";
import { embedQuery } from "./embed";
import { findOwned, findSpeakers, type Owned } from "./speakers";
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

/** Room for messages that only share a related word, on top of the rest. */
const BY_RELATED = 12;

/** Room kept for recent chat, which is what most questions are about. */
const BY_RECENT_MEANING = 12;
const RECENT_DAYS = 60;

/** Pieces fetched to fill those from. */
const CANDIDATES = 32;

/** Longer than this says nothing more to the model about who said what. */
const EXCERPT_CHARS = 300;

/** Too common in questions to be worth matching on. */
const STOP_WORDS = new Set(
  "a about an and any anyone are as asked at be been but by can could did do does doing else ever fini for from get give gave had has have he her hey him his how i if in is it its just know last like me mention mentioned my of on or our said say says she so someone talk talked talking tell that the their them there they thing this time to told up us was we were what when where which who whos whose why will with would you your".split(
    " ",
  ),
);

export type SearchContext = {
  store: SearchStore;
  guildId: string;
  /** Already checked: only channels this answer may draw on. */
  channelIds: string[];
  /** Thinks of other words for a topic. Left out, only its own are matched. */
  relatedTerms?: (topic: string) => Promise<string[]>;
};

export type SearchResult = {
  /** Every message found, in the order the model sees them; [1] is the first. */
  messages: StoredMessage[];
  /** The conversations as text, numbered and dated. */
  excerpts: string;
  /** The first message of the closest pieces, for when there's no model to answer. */
  closest: StoredMessage[];
  /** Set when the people asked about never use the question's own words. */
  unsaid?: { by: string[]; words: string[] };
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

/** The start of a word that its other forms share: "gooning" and "gooner". */
const stem = (word: string) =>
  word.length > 4 ? word.replace(/(?:ing|ers?|ed|es|s)$/, "") : word;

/**
 * Whether any message uses one of the words, in any form. Checked here because
 * the model, shown a message about the same thing, said the word was in it.
 */
export const usesAny = (
  messages: Pick<StoredMessage, "text">[],
  words: string[],
): boolean => {
  const stems = words.map(stem);
  return messages.some(({ text }) =>
    (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).some((said) =>
      stems.some((start) =>
        start.length > 2 ? said.startsWith(start) : said === start,
      ),
    ),
  );
};

/** Say how a thing is, not which thing: "how's Sam's new garden coming along". */
const NOT_THINGS = new Set(
  "going coming along now lately currently these days today still new old".split(
    " ",
  ),
);

/**
 * Whether a conversation only brings up the thing as somebody else's own.
 *
 * Asked about one person's basement, the model gave them the broken outlets
 * from another's in 6 answers out of 10. Telling it to mind whose was whose
 * didn't stop it, so it isn't shown them. Kept if there's any doubt: only
 * "my" or "our" from someone else, with no sign of the person asked about.
 */
export const isSomeoneElses = (
  messages: Pick<StoredMessage, "authorId" | "replyToId" | "text">[],
  { ids, names }: Owned,
  thingWords: string[],
): boolean => {
  const about = messages.filter((message) => usesAny([message], thingWords));
  return (
    about.length > 0 &&
    about.every(({ authorId, replyToId, text }) => {
      const lower = text.toLowerCase();
      return (
        !ids.includes(authorId) &&
        !(replyToId && ids.includes(replyToId)) &&
        /\b(?:my|our|mine|ours)\b/.test(lower) &&
        !/\b(?:your|yours|his|her|hers|their|theirs)\b/.test(lower) &&
        !ids.some((id) => text.includes(id)) &&
        !names.some((name) => lower.includes(name.toLowerCase()))
      );
    })
  );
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

/**
 * The best of each list, then the second best, and so on. Related words come
 * closest first; ranked together, a rare but barely related one won.
 */
export const takeTurns = (lists: Chunk[][]): Chunk[] => {
  const longest = Math.max(0, ...lists.map(({ length }) => length));
  const turns = Array.from({ length: longest }, (_, i) =>
    lists.flatMap((list) => list[i] ?? []),
  ).flat();
  return [...new Map(turns.map((chunk) => [chunk.id, chunk])).values()];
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
 *
 * Asked what someone said, it looks only at conversations they were part of,
 * and leaves their name out of the search. Otherwise the name outweighs the
 * topic, and brings back whatever was said to or about them.
 * @param question What was asked, in the asker's own words
 * @param standalone The same question with its references filled in, for one
 *   like "who was that?" that means nothing without the chat before it
 */
export const searchMessages = async (
  { store, guildId, channelIds, relatedTerms }: SearchContext,
  question: string,
  standalone = question,
): Promise<SearchResult> => {
  const nameOf = store.namesIn(guildId);
  const queries = [...new Set([question.trim(), standalone.trim()])].filter(
    Boolean,
  );
  // "What did he say?" only names him once its references are filled in, so
  // whoever either version names counts for both.
  const people = store.names(guildId);
  const asked = queries.map((query) => findSpeakers(query, people));
  const speakers = [...new Set(asked.flatMap(({ ids }) => ids))];
  const topics = [...new Set(asked.map(({ topic }) => topic))];
  const nicknames = store.nicknames(guildId);

  // The last is the one that stands on its own.
  const topic = topics.at(-1) ?? "";
  const topicWords = keywords(topic, nicknames);

  const owned = speakers.length ? undefined : findOwned(topic, people);
  const thingWords = owned
    ? keywords(owned.thing, []).filter((word) => !NOT_THINGS.has(word))
    : [];
  const take = (chunks: Chunk[], budget: number) =>
    takeMessages(
      owned && thingWords.length
        ? chunks.filter(
            ({ messageIds }) =>
              !isSomeoneElses(store.byIds(messageIds), owned, thingWords),
          )
        : chunks,
      budget,
    );

  const lists = (
    await Promise.all(
      topics.map(async (topic) => {
        try {
          const vector = await embedQuery(topic);
          return [
            take(
              store.nearest(vector, channelIds, CANDIDATES, 0, speakers),
              BY_MEANING,
            ),
            take(
              store.nearest(
                vector,
                channelIds,
                CANDIDATES,
                daysAgo(RECENT_DAYS),
                speakers,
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
  for (const topic of topics) {
    lists.push(
      take(
        store.matching(
          keywords(topic, nicknames),
          channelIds,
          CANDIDATES,
          speakers,
        ),
        BY_KEYWORD,
      ),
    );
  }

  /*
   * Other words are only looked for when the question's own turned up nothing.
   * Otherwise they cost three seconds, and bring in more that's off the topic
   * for the model to mix up.
   */
  const ownWordsFound = usesAny(
    lists
      .flat()
      .flatMap(({ messageIds }) => store.byIds(messageIds))
      .filter(
        ({ authorId }) => !speakers.length || speakers.includes(authorId),
      ),
    topicWords,
  );
  const terms =
    relatedTerms && topicWords.length && !ownWordsFound
      ? (await relatedTerms(topic)).filter((term) => !topicWords.includes(term))
      : [];
  if (terms.length) {
    const found = new Set(lists.flat().map(({ id }) => id));
    const perTerm = terms.map((term) =>
      store.matching([term], channelIds, CANDIDATES, speakers),
    );
    lists.push(
      take(
        takeTurns(perTerm).filter(({ id }) => !found.has(id)),
        BY_RELATED,
      ),
    );
  }

  const chunks = [
    ...new Map(lists.flat().map((chunk) => [chunk.id, chunk])).values(),
  ];
  const excerpts = buildExcerpts(chunks, store, nameOf);
  const theirs = excerpts.messages.filter(({ authorId }) =>
    speakers.includes(authorId),
  );
  return {
    standalone: queries[1],
    ...excerpts,
    ...(speakers.length &&
      topicWords.length &&
      !usesAny(theirs, topicWords) && {
        unsaid: { by: speakers.map(nameOf), words: topicWords },
      }),
    closest: chunks.slice(0, 3).flatMap(({ messageIds }) => {
      const messages = store.byIds(messageIds);
      return (
        messages.find(({ authorId }) => speakers.includes(authorId)) ??
        messages[0] ??
        []
      );
    }),
  };
};
