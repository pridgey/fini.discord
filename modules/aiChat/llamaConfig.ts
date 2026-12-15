/**
 * Connection details for the llama.cpp server started alongside the bot.
 *
 * Split out from converseWithLlama so llamaTools can reach them without the
 * two modules importing each other.
 */

/** Where the llama.cpp server is listening. */
export const LLAMA_API_URL =
  process.env.LLAMA_API_URL || "http://127.0.0.1:8081";

/**
 * The `-hf` repo the server was launched with. llama.cpp echoes this back from
 * /v1/models and, in router mode, uses it to pick which model answers.
 */
export const LLAMA_MODEL =
  process.env.LLAMA_MODEL || "ggml-org/gemma-4-E2B-it-GGUF:Q8_0";

/**
 * One OpenAI-compatible llama.cpp server that can answer a chat.
 *
 * There are two: a small model on the CPU for everyday chat, and a bigger one
 * on the GPU for questions that need real knowledge. See routeModel.ts for how
 * a message is sent to one or the other.
 */
export type LlamaBackend = {
  /** Short name for the logs. */
  name: "light" | "heavy";
  url: string;
  model: string;
  /** Sent as a bearer token when the server was started with --api-key. */
  apiKey?: string;
  /**
   * Whether the model's chat template keeps a system turn placed after the
   * conversation. Gemma's does, and Fini relies on that: the last instruction
   * before generation is the one a small model follows. Qwen's turns it into a
   * user message reading "[System note] ...", which the model then answers as
   * if the user had said it - so for Qwen those turns are folded into the
   * opening system message instead.
   */
  trailingSystemTurns: boolean;
};

/**
 * Gemma on the CPU: started alongside the bot, answers everyday chat.
 *
 * `npm start` gives it `--cache-ram 1024`. llama.cpp otherwise keeps up to
 * 8 GB of past prompts in RAM, and on this 15 GB machine Gemma had 5.7 GB of
 * itself in swap, slowing every reply.
 */
export const LIGHT_BACKEND: LlamaBackend = {
  name: "light",
  url: LLAMA_API_URL,
  model: LLAMA_MODEL,
  trailingSystemTurns: true,
};

/**
 * The bigger model on the GPU, for questions that need precise knowledge.
 *
 * Not started by the bot - it's a separate, shared server (also used for
 * coding), so Fini has to cope with it being busy or down. The defaults
 * match the Qwen3.5-9B server on this machine.
 */
export const HEAVY_BACKEND: LlamaBackend = {
  name: "heavy",
  url: process.env.LLAMA_HEAVY_API_URL || "http://127.0.0.1:8000",
  model: process.env.LLAMA_HEAVY_MODEL || "local-coder",
  apiKey: process.env.LLAMA_HEAVY_API_KEY || undefined,
  trailingSystemTurns: false,
};

/**
 * The vision model that reads attached images before Fini answers - see
 * imageNote.ts. Optional: when it isn't running, Gemma looks at the image
 * itself.
 *
 * Started by `npm start` (Qwen3-VL 4B). Its flags, each learned the hard way:
 * - `-ngl 99 --no-mmproj-offload`: the model on the GPU, beside the shared
 *   Qwen3.5-9B, with the image encoder on the CPU. Both on the GPU left no
 *   room to encode an image.
 * - `--sleep-idle-seconds 300`: after five quiet minutes it frees its ~3 GB of
 *   GPU and most of its RAM. Waking costs about 12 seconds.
 * - `--cache-ram 0`: llama.cpp otherwise keeps up to 8 GB of past prompts in
 *   RAM. Every image is new, so it only filled 6.5 GB and pushed Gemma and
 *   the bot into swap.
 * - `-np 1 --image-max-tokens 2048`: with several slots sharing the 4k
 *   context, a large photo found no room and failed to decode.
 * - `|| echo ...`: a crash must not trip --kill-others-on-fail and take the
 *   bot down; Fini falls back to Gemma instead.
 */
export const VISION_BACKEND = {
  url: process.env.LLAMA_VISION_API_URL || "http://127.0.0.1:8094",
  model: process.env.LLAMA_VISION_MODEL || "qwen3-vl-4b",
};

/**
 * The decision model (Kev-0.8B) that picks a backend for each message. It
 * answers through llama.cpp's /v1/systemone endpoint rather than chat.
 */
export const ROUTER_API_URL =
  process.env.ROUTER_API_URL || "http://127.0.0.1:8092";
