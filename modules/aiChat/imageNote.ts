/**
 * The "what I see" step for images sent to the local chat.
 *
 * Gemma can take an image directly, but it reads them poorly. A dedicated
 * vision model (Qwen3-VL 4B) looks at the image first, with the user's message
 * as its task, and writes a short note on what is visible. Fini then works
 * from that note as text: the search step and Kev's routing treat it like any
 * other message, and the note is saved in history so a follow-up about the
 * image still has something to refer to.
 *
 * When the image alone settles the question - reading a sign, counting, naming
 * what is shown - the vision model answers it outright and Fini stops there.
 *
 * Asked to answer directly, the same model scored 4 of 14 with 7 partly right
 * on scripts/eval-local-images.ts: it recognised more than Gemma (the Mona
 * Lisa, 五 drawn in sauce, Hokusai) but padded answers with invented facts - a
 * "Gouda 5" cheese brand, a "Color No. 58" paint standard. Hence the note is
 * limited to what is visible, and a direct answer only to what is visible.
 */
import { VISION_BACKEND } from "./llamaConfig";

/**
 * Long enough for a CPU-side image encode on a busy machine (about 30s in
 * testing) with room to spare; short enough that a stuck server still leaves
 * time for Gemma to look at the image instead.
 */
const VISION_TIMEOUT_MS = 120_000;

/** The note is a few sentences; this only stops a runaway. */
const VISION_MAX_TOKENS = 400;

export type ImageNote = {
  /** What the image shows that matters for the user's message. */
  sees: string;
  /** The whole answer, when the image alone settles it; otherwise "". */
  answer: string;
};

const NOTE_SCHEMA = {
  type: "object",
  properties: {
    sees: { type: "string" },
    answer: { type: "string" },
  },
  required: ["sees", "answer"],
  additionalProperties: false,
};

/**
 * The instruction sent alongside the image, built around what the user asked.
 *
 * Exported for testing.
 * @param message What the user said when they sent the image
 * @returns The text half of the vision request
 */
export const buildImageTask = (message: string): string =>
  [
    `The user sent this image to a chat assistant that cannot see it, with the message: "${message.trim()}"`,
    "Look at the image with that message in mind and return JSON with two fields.",
    "sees: what the image shows that matters for the message, in a few plain sentences. Copy any text in the image exactly, in its original script, but only text you can clearly read - never guess at a signature, inscription or small print. If you recognise a well-known landmark, artwork, species, product or character, name it and say how sure you are. Describe only what is visible: no history, dates, measurements, background facts or advice.",
    'answer: only if the message asks about nothing but what is visible - reading the text, naming or counting what is shown, describing it - one or two sentences that open with the direct answer to what they asked - the number, the name, the solution, what the text says - then what it rests on. If answering needs any fact that is not visible in the image - a height, a date, an official name, who made something, whether it is safe - or you are unsure, leave it as an empty string "" and the assistant will answer from your note.',
  ].join("\n\n");

/**
 * How the note appears to the rest of Fini: appended to the user's message,
 * both for this answer and in saved history.
 * @param message What the user said
 * @param note What the vision model saw
 * @returns The message with the note attached
 */
export const withImageNote = (message: string, note: ImageNote): string =>
  `${message}\n\n[The user attached an image. What it shows: ${note.sees.trim()}]`;

/**
 * Reads an image with the vision model. Never throws: an error, a timeout or
 * a malformed reply all return undefined, and the caller falls back to letting
 * Gemma look at the image itself.
 * @param imageDataUrl The image, as a data: URL
 * @param message What the user said when they sent it
 * @returns The note, or undefined if the vision model couldn't produce one
 */
export const readImage = async (
  imageDataUrl: string,
  message: string,
): Promise<ImageNote | undefined> => {
  const started = Date.now();
  try {
    const response = await fetch(`${VISION_BACKEND.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: VISION_BACKEND.model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: buildImageTask(message) },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          },
        ],
        max_tokens: VISION_MAX_TOKENS,
        // Low, because this is transcription and identification, not writing.
        temperature: 0.2,
        response_format: {
          type: "json_schema",
          json_schema: { name: "image_note", schema: NOTE_SCHEMA },
        },
      }),
      signal: AbortSignal.timeout(VISION_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`${response.status} ${await response.text()}`);
    }

    const result = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const note = parseNote(result.choices?.[0]?.message?.content ?? "");
    if (!note) throw new Error("no usable note in the reply");

    console.log("Image note", { ms: Date.now() - started, ...note });
    return note;
  } catch (err) {
    console.error(
      "Vision model unavailable, letting the chat model see the image:",
      err,
    );
    return undefined;
  }
};

/**
 * Reads the vision model's JSON, tolerating a code fence around it.
 *
 * Exported for testing.
 * @param content The raw reply
 * @returns The note, or undefined if it isn't one
 */
export const parseNote = (content: string): ImageNote | undefined => {
  try {
    const parsed = JSON.parse(
      content
        .trim()
        .replace(/^```(?:json)?\s*/, "")
        .replace(/```$/, ""),
    ) as Partial<ImageNote>;
    if (typeof parsed.sees !== "string" || !parsed.sees.trim()) {
      return undefined;
    }
    return {
      sees: parsed.sees.trim(),
      answer: typeof parsed.answer === "string" ? parsed.answer.trim() : "",
    };
  } catch {
    return undefined;
  }
};
