/**
 * Does "hey fini, who said...?" find the right message and name the right person?
 *
 * Runs the real steps on the real index: Gemma deciding whether to search, the
 * search, and the big model answering. Nothing is posted to Discord.
 *
 * Usage:
 *   bun --env-file=.env run scripts/eval-server-search.ts            (everything)
 *   bun --env-file=.env run scripts/eval-server-search.ts --only decide
 *   bun --env-file=.env run scripts/eval-server-search.ts --only find
 *   bun --env-file=.env run scripts/eval-server-search.ts --only answer
 *
 * The questions are about real people's messages, so they live in the
 * gitignored search_data/eval.json and never in this file:
 *   {
 *     "asker": "name of whoever is asking",
 *     "questions": [{ "q": "...", "ids": ["message ids that answer it"], "says": "name or word a right answer has" }],
 *     "missing": ["questions nothing in the server answers"],
 *     "other": ["messages that should not search the server"]
 *   }
 */
import { parseArgs } from "node:util";
import {
  answerFromServer,
  retrieve,
} from "../modules/aiChat/converseWithLlama";
import { getAvailableTools } from "../modules/aiChat/llamaTools";
import type { ServerSearch } from "../modules/serverSearch/answer";
import { searchServers } from "../modules/serverSearch/config";
import { relatedTerms } from "../modules/serverSearch/expand";
import { searchMessages } from "../modules/serverSearch/search";
import { searchStore } from "../modules/serverSearch/store";

type Questions = {
  asker: string;
  questions: { q: string; ids: string[]; says: string }[];
  missing: string[];
  other: string[];
};

const { values } = parseArgs({ options: { only: { type: "string" } } });
const wants = (step: string) => !values.only || values.only === step;

const set: Questions = await Bun.file("search_data/eval.json").json();
const guildId = searchServers()[0];
const store = searchStore();
const nicknames = store.nicknames(guildId);
const context = {
  store,
  guildId,
  channelIds: store.channels(guildId).map(({ id }) => id),
  relatedTerms,
};
const serverSearch: ServerSearch = {
  guildId,
  askerName: set.asker,
  people: [
    ...new Set([
      ...store.memberNames(guildId),
      ...nicknames.map(({ nickname }) => nickname),
    ]),
  ],
  nicknames,
  nameOf: store.namesIn(guildId),
  search: (question, standalone) =>
    searchMessages(context, question, standalone),
};

const decide = async () => {
  let right = 0;
  const cases = [
    ...[...set.questions.map(({ q }) => q), ...set.missing].map((q) => ({
      q,
      should: true,
    })),
    ...set.other.map((q) => ({ q, should: false })),
  ];
  const tools = await getAvailableTools();
  for (const { q, should } of cases) {
    const started = Date.now();
    const { found } = await retrieve(
      q,
      [{ role: "user", content: q }],
      tools,
      false,
      serverSearch,
    );
    const searched = !!found;
    if (searched === should) right++;
    console.log(
      `${searched === should ? "ok   " : "WRONG"} ${searched ? "searched" : "didn't  "} ${((Date.now() - started) / 1000).toFixed(1)}s | ${q}`,
    );
  }
  console.log(`Decided right: ${right}/${cases.length}\n`);
};

const find = async () => {
  let right = 0;
  for (const { q, ids } of set.questions) {
    const started = Date.now();
    const { messages } = await searchMessages(context, q);
    const found = messages.some(({ id }) => ids.includes(id));
    if (found) right++;
    console.log(
      `${found ? "ok   " : "WRONG"} ${messages.length} messages, ${Date.now() - started}ms | ${q}`,
    );
  }
  console.log(`Found: ${right}/${set.questions.length}\n`);
};

const answer = async () => {
  let right = 0;
  for (const { q, says } of [
    ...set.questions,
    ...set.missing.map((q) => ({ q, says: "couldn't find" })),
  ]) {
    const started = Date.now();
    const { responseText, links } = await answerFromServer(
      q,
      await searchMessages(context, q),
      serverSearch,
    );
    const ok = responseText
      .replaceAll("’", "'")
      .toLowerCase()
      .includes(says.toLowerCase());
    if (ok) right++;
    console.log(
      `${ok ? "ok   " : "CHECK"} ${Math.round((Date.now() - started) / 1000)}s | ${q}\n${responseText}\n${links}\n`,
    );
  }
  console.log(`Named what was expected: ${right}`);
};

// One at a time: together they had the models fighting over memory.
if (wants("find")) await find();
if (wants("decide")) await decide();
if (wants("answer")) await answer();
