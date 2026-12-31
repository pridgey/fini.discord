import { HEAVY_BACKEND } from "../aiChat/llamaConfig";

/**
 * Thinks of other words for what a question is about, so slang finds messages
 * that say the same thing plainly, and the other way round. Searching by
 * meaning alone doesn't: the embedding model is small, and knows little slang.
 *
 * Uses the big model. Gemma took 14 seconds and came back with nothing.
 */

/** Usually takes about 3 seconds. The search goes ahead without it after this. */
const TIMEOUT_MS = 10_000;

const MAX_TERMS = 10;

/** The meaning comes first because, asked only for words, it listed "goon face". */
const PROMPT = `You help search a group of friends' old Discord messages by keyword. First say in a few plain words what the question's topic means, reading slang the way people online use it, sexual slang included. Then list up to ${MAX_TERMS} single words, closest in meaning first, that messages about that topic would contain without using the question's own words: plain words for what it means, synonyms, and other slang, crude words included. Do not list the question's words, variations of them, people's names, or general words like "talk". If the topic is a name or abbreviation you are not sure of, or there is no topic, list nothing.`;

const RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "terms",
    schema: {
      type: "object",
      properties: {
        meaning: { type: "string", maxLength: 120 },
        terms: {
          type: "array",
          items: { type: "string", maxLength: 24 },
          maxItems: MAX_TERMS,
        },
      },
      required: ["meaning", "terms"],
    },
  },
};

/** Reads the terms out of the model's reply. Empty if it isn't usable. */
export const parseTerms = (content: string): string[] => {
  try {
    const terms: unknown = JSON.parse(content)?.terms;
    if (!Array.isArray(terms)) return [];
    const usable = terms
      .filter((term): term is string => typeof term === "string")
      .map((term) => term.trim().toLowerCase())
      .filter((term) => /[\p{L}\p{N}]{2}/u.test(term));
    return [...new Set(usable)].slice(0, MAX_TERMS);
  } catch {
    return [];
  }
};

/**
 * Other words that messages about a topic might use.
 *
 * Never throws: if the model is busy or down, the search does without.
 */
export const relatedTerms = async (topic: string): Promise<string[]> => {
  const { url, model, apiKey } = HEAVY_BACKEND;
  try {
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: PROMPT },
          { role: "user", content: topic.slice(0, 500) },
        ],
        max_tokens: 200,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
        response_format: RESPONSE_FORMAT,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`model responded ${response.status}`);
    const result = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return parseTerms(result.choices?.[0]?.message?.content ?? "");
  } catch (err) {
    console.error("Search: no related words this time:", err);
    return [];
  }
};
