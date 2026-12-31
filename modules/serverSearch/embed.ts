import { EMBED_API_URL } from "./config";
import type { SearchStore } from "./store";

/**
 * Turns text into vectors with EmbeddingGemma, so a search can match what was
 * meant: a question about "anistocks" finds "how does the anime stock work".
 *
 * On a trial of 12 questions it ranked the right messages in the top 8 every
 * time. A smaller model (bge-small) put one of them 1,625th.
 */

/** The model was trained with these in front, one for each side of a search. */
const QUERY_PREFIX = "task: search result | query: ";
const DOCUMENT_PREFIX = "title: none | text: ";

const BATCH = 16;

/** Generous: the server frees its memory when idle and reloads on demand. */
const TIMEOUT_MS = 60_000;

const embed = async (input: string[]): Promise<Float32Array[]> => {
  const response = await fetch(`${EMBED_API_URL}/v1/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `embedding server responded ${response.status}: ${(await response.text()).slice(0, 200)}`,
    );
  }

  const { data } = (await response.json()) as {
    data: { index: number; embedding: number[] }[];
  };
  if (data?.length !== input.length) {
    throw new Error(`asked for ${input.length} vectors, got ${data?.length}`);
  }
  return data
    .sort((a, b) => a.index - b.index)
    .map(({ embedding }) => normalize(embedding));
};

/** Scales a vector to length 1, so comparing two is only a dot product. */
export const normalize = (values: number[]): Float32Array => {
  const length = Math.hypot(...values) || 1;
  return Float32Array.from(values, (value) => value / length);
};

export const embedQuery = async (text: string): Promise<Float32Array> =>
  (await embed([QUERY_PREFIX + text.slice(0, 1000)]))[0];

/** A piece the model can't take whole is tried again at these lengths. */
const RETRY_CHARS = [1500, 500];

const embedOne = async (text: string): Promise<Float32Array> => {
  let lastError: unknown;
  for (const chars of [Infinity, ...RETRY_CHARS]) {
    try {
      return (await embed([DOCUMENT_PREFIX + text.slice(0, chars)]))[0];
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
};

/**
 * Gives vectors to pieces that don't have one yet.
 *
 * Throws if the embedding server is down. Nothing is lost: the pieces stay
 * waiting, and keyword search finds them in the meantime.
 * @param limit The most pieces to do in one go
 * @returns How many were done
 */
export const embedWaiting = async (
  store: SearchStore,
  limit = Infinity,
): Promise<number> => {
  let done = 0;
  while (done < limit) {
    const batch = store.waiting(Math.min(BATCH, limit - done));
    if (!batch.length) break;

    let vectors: Float32Array[];
    try {
      vectors = await embed(batch.map(({ text }) => DOCUMENT_PREFIX + text));
    } catch {
      // One oversized piece fails its whole batch, so go one at a time.
      vectors = [];
      for (const { text } of batch) vectors.push(await embedOne(text));
    }
    batch.forEach(({ id, text }, i) => store.setVector(id, text, vectors[i]));
    done += batch.length;
  }
  return done;
};
