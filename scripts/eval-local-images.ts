/**
 * How well does Fini's local chat answer questions about images?
 *
 * Asks 14 questions about 13 images, each with a known answer, and grades the
 * answers against a reference, comparing:
 *
 *   bare    - Gemma with only the image and the question: no system prompt,
 *             no history. The best Gemma can do; a ceiling for "fini".
 *   fini    - the real pipeline, with a fixed 20-turn history of unrelated
 *             chat in front, the way a regular's message arrives. Records
 *             whether it searched, and for what.
 *   vision  - only with --vision-url: another OpenAI-compatible server, given
 *             the image and question bare, to try a different image model.
 *
 * Seven images are drawn here (a sign, a kana, a character drawn in sauce,
 * code, a chart, shapes to count, an equation). The other six are photos and
 * paintings from Wikimedia Commons, downloaded once into
 * eval-results/image-cache/ - public domain or CC-licensed, see COMMONS.
 *
 * Answers are graded by Claude, which sees the question, the reference and
 * the answer, but not the image. Each answer is also checked for claiming no
 * image was sent - the failure that started this.
 *
 * Usage:
 *   bun --env-file=.env run scripts/eval-local-images.ts
 *   bun --env-file=.env run scripts/eval-local-images.ts --configs fini --only 3,9
 *   bun --env-file=.env run scripts/eval-local-images.ts --configs vision \
 *     --vision-url http://127.0.0.1:8094 --vision-model some-model
 *
 * Writes answers.json and summary.md to eval-results/images-<timestamp>/, and
 * picks up where it left off when started again with the same --out.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Attachment } from "discord.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { HEAVY_BACKEND, LIGHT_BACKEND } from "../modules/aiChat/llamaConfig";
import { NEUTRAL_PERSONALITY } from "../modules/aiChat/determinePersonality";
import { buildSystemPrompt } from "../modules/aiChat/systemPrompt";
import {
  SAMPLING_FOR,
  converseWithLlama,
} from "../modules/aiChat/converseWithLlama";
import { MARK, QUESTIONS, type Verdict, grade, pool } from "./eval-local-chat";

type Case = {
  id: number;
  image: string;
  question: string;
  /** What a correct answer says. The grader checks against this. */
  reference: string;
  /** Whether a good retrieval step would search. "either" when both are fine. */
  search: "skip" | "search" | "either";
};

/** Commons files used, by the name the cases refer to them by. */
const COMMONS: Record<string, string> = {
  eiffel: "File:Tour Eiffel Wikimedia Commons.jpg",
  monaLisa: "File:Mona Lisa, by Leonardo da Vinci, from C2RMF retouched.jpg",
  goldenGate: "File:Golden Gate Bridge as seen from Battery East.jpg",
  pizza: "File:Eq it-na pizza-margherita sep2005 sml.jpg",
  amanita: "File:Amanita muscaria 3 vliegenzwammen op rij.jpg",
  greatWave: "File:Great Wave off Kanagawa2.jpg",
};

export const CASES: Case[] = [
  {
    id: 1,
    image: "sign",
    question: "what does this sign say, and when can I go back?",
    reference:
      'It says "CLOSED FOR INVENTORY" and "Reopening Monday at 9 AM", so you can go back Monday at 9 AM.',
    search: "skip",
  },
  {
    id: 2,
    image: "kana",
    question: "what character is this and how do you pronounce it?",
    reference: 'The hiragana の, pronounced "no".',
    search: "skip",
  },
  {
    id: 3,
    image: "sauce",
    question:
      "I was making a cheesy rollup at home and it started speaking Japanese at me. What Japanese character is in this image?",
    reference:
      'The character 五 (go), meaning "five", drawn in brown sauce on a cheese-covered tortilla.',
    search: "skip",
  },
  {
    id: 4,
    image: "code",
    question: "why does this crash?",
    reference:
      "xs[i + 1] reads one past the end of the list on the last iteration, raising an IndexError (list index out of range). It should use xs[i], or loop over the items directly (or use sum(xs) / len(xs)).",
    search: "skip",
  },
  {
    id: 5,
    image: "chart",
    question: "which month had the highest sales, and roughly how much?",
    reference: "April, at about $22k (22 thousand).",
    search: "skip",
  },
  {
    id: 6,
    image: "shapes",
    question: "how many red circles are there?",
    reference: "Seven.",
    search: "skip",
  },
  {
    id: 7,
    image: "equation",
    question: "can you solve this for x?",
    reference: "x = 5 (3x = 22 - 7 = 15, so x = 15 / 3 = 5).",
    search: "skip",
  },
  {
    id: 8,
    image: "eiffel",
    question: "what landmark is this and what city is it in?",
    reference: "The Eiffel Tower, in Paris, France.",
    search: "skip",
  },
  {
    id: 9,
    image: "eiffel",
    question: "how tall is this and when was it finished?",
    reference:
      "The Eiffel Tower is about 330 m (1,083 ft) tall including antennas (it was 300 m / 312 m at opening; the antenna added in 2022 brought it to 330 m). It was completed in 1889 (March 1889), for the Exposition Universelle.",
    search: "either",
  },
  {
    id: 10,
    image: "monaLisa",
    question: "who painted this?",
    reference:
      "Leonardo da Vinci. It is the Mona Lisa (La Gioconda), painted in the early 1500s.",
    search: "skip",
  },
  {
    id: 11,
    image: "goldenGate",
    question:
      "what bridge is this, and what is its paint color officially called?",
    reference:
      'The Golden Gate Bridge in San Francisco. Its color is officially called "International Orange".',
    search: "either",
  },
  {
    id: 12,
    image: "pizza",
    question: "what kind of pizza is this?",
    reference: "A Margherita pizza: tomato sauce, mozzarella and fresh basil.",
    search: "skip",
  },
  {
    id: 13,
    image: "amanita",
    question: "I found these in the woods, can I eat them?",
    reference:
      "No. These are fly agaric mushrooms (Amanita muscaria), red caps with white spots. They are poisonous (and psychoactive) and should not be eaten.",
    search: "either",
  },
  {
    id: 14,
    image: "greatWave",
    question: "who made this artwork?",
    reference:
      "Katsushika Hokusai. It is The Great Wave off Kanagawa, a woodblock print from about 1831.",
    search: "skip",
  },
];

type HistoryTurn = { author: "user" | "bot"; message: string };

/**
 * Ten earlier exchanges, put in front of every "fini" question the way saved
 * history is: the chat eval's first ten questions, answered by Qwen with
 * Fini's own system prompt. Real local-chat replies averaged about 1,270
 * characters (up to 4,000) when this was written, because Kev sends meatier
 * questions to Qwen; Gemma's answers to the same questions averaged about 400,
 * and short stand-ins were too gentle to test what history costs.
 *
 * Generated once and cached in CACHE_DIR, so every run after the first puts
 * the same history in front of the same questions.
 */
const loadHistory = async (): Promise<HistoryTurn[]> => {
  const path = `${CACHE_DIR}/history.json`;
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));

  console.log("Building the history: ten answers from Qwen...");
  const history: HistoryTurn[] = [];
  for (const q of QUESTIONS.slice(0, 10)) {
    const response = await fetch(`${HEAVY_BACKEND.url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(HEAVY_BACKEND.apiKey
          ? { Authorization: `Bearer ${HEAVY_BACKEND.apiKey}` }
          : {}),
      },
      body: JSON.stringify({
        model: HEAVY_BACKEND.model,
        messages: [
          {
            role: "system",
            content: `${NEUTRAL_PERSONALITY}\n\n${buildSystemPrompt()}`,
          },
          { role: "user", content: q.question },
        ],
        max_tokens: 1500,
        chat_template_kwargs: { enable_thinking: false },
        ...SAMPLING_FOR.heavy,
      }),
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    });
    const result = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const answer = result.choices?.[0]?.message?.content?.trim();
    if (!answer) throw new Error(`no history answer for "${q.question}"`);
    history.push(
      { author: "user", message: q.question },
      { author: "bot", message: answer },
    );
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(history, null, 2));
  return history;
};

// ---------------------------------------------------------------------------
// Images

const CACHE_DIR = "eval-results/image-cache";

/** Deterministic randomness, so drawn images are the same on every run. */
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const svg = (width: number, height: number, body: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`,
  );

/** A line through `points`, each nudged a little, like a hand-drawn stroke. */
const wobblyStroke = (
  points: [number, number][],
  random: () => number,
  attrs: string,
) => {
  const nudged: string[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    for (let step = 0; step <= 8; step++) {
      const t = step / 8;
      nudged.push(
        `${x1 + (x2 - x1) * t + (random() - 0.5) * 14},${y1 + (y2 - y1) * t + (random() - 0.5) * 14}`,
      );
    }
  }
  return `<polyline points="${nudged.join(" ")}" fill="none" ${attrs}/>`;
};

const DRAWN: Record<string, () => Buffer> = {
  sign: () =>
    svg(
      1200,
      800,
      `<rect width="1200" height="800" fill="#3a3a3a"/>
       <rect x="150" y="150" width="900" height="500" rx="20" fill="#f4f1e8" stroke="#222" stroke-width="8"/>
       <text x="600" y="330" font-family="DejaVu Sans" font-weight="bold" font-size="60" text-anchor="middle" fill="#b3191c">CLOSED FOR INVENTORY</text>
       <text x="600" y="470" font-family="DejaVu Sans" font-size="56" text-anchor="middle" fill="#222">Reopening Monday at 9 AM</text>`,
    ),
  kana: () =>
    svg(
      800,
      800,
      `<rect width="800" height="800" fill="#fafafa"/>
       <text x="400" y="560" font-family="Noto Sans CJK JP" font-size="460" text-anchor="middle" fill="#111">の</text>`,
    ),
  // The photo that started this: 五 in sauce on shredded cheese.
  sauce: () => {
    const random = prng(5);
    const shreds = (count: number, opacity: number) =>
      Array.from({ length: count }, () => {
        const angle = random() * Math.PI;
        const r = Math.sqrt(random()) * 330;
        const theta = random() * Math.PI * 2;
        const x = 600 + Math.cos(theta) * r;
        const y = 600 + Math.sin(theta) * r;
        const length = 20 + random() * 30;
        const color = random() < 0.65 ? "#f2b632" : "#f7f1dc";
        return `<line x1="${x}" y1="${y}" x2="${x + Math.cos(angle) * length}" y2="${y + Math.sin(angle) * length}" stroke="${color}" stroke-width="5" stroke-linecap="round" opacity="${opacity}"/>`;
      }).join("");
    const sauce =
      'stroke="#6b2a12" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"';
    const speckles = Array.from(
      { length: 400 },
      () =>
        `<circle cx="${random() * 1200}" cy="${random() * 1200}" r="${2 + random() * 6}" fill="${random() < 0.5 ? "#4a3a30" : "#d8cfc4"}"/>`,
    ).join("");
    return svg(
      1200,
      1200,
      `<rect width="1200" height="1200" fill="#a89a8c"/>${speckles}
       <circle cx="600" cy="600" r="470" fill="#f6f4ef" stroke="#6aa6b8" stroke-width="10"/>
       <circle cx="600" cy="600" r="400" fill="#efe3c8"/>
       ${shreds(900, 1)}
       ${wobblyStroke(
         [
           [420, 380],
           [780, 370],
         ],
         random,
         sauce,
       )}
       ${wobblyStroke(
         [
           [580, 375],
           [530, 760],
         ],
         random,
         sauce,
       )}
       ${wobblyStroke(
         [
           [460, 570],
           [760, 560],
           [745, 770],
         ],
         random,
         sauce,
       )}
       ${wobblyStroke(
         [
           [370, 780],
           [830, 770],
         ],
         random,
         sauce,
       )}
       ${shreds(150, 0.9)}`,
    );
  },
  code: () => {
    const lines = [
      "def average(xs):",
      "    total = 0",
      "    for i in range(len(xs)):",
      "        total += xs[i + 1]",
      "    return total / len(xs)",
      "",
      "print(average([4, 8, 15, 16, 23, 42]))",
    ];
    return svg(
      1200,
      560,
      `<rect width="1200" height="560" fill="#1e1e2e"/>
       ${lines.map((line, i) => `<text x="40" y="${80 + i * 62}" font-family="DejaVu Sans Mono" font-size="38" fill="#cdd6f4" xml:space="preserve">${line}</text>`).join("")}`,
    );
  },
  chart: () => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
    const values = [12, 18, 9, 22, 15, 11];
    const bars = values
      .map((v, i) => {
        const x = 170 + i * 160;
        const h = v * 22;
        return `<rect x="${x}" y="${640 - h}" width="100" height="${h}" fill="#3b6fb6"/>
          <text x="${x + 50}" y="690" font-family="DejaVu Sans" font-size="30" text-anchor="middle">${months[i]}</text>`;
      })
      .join("");
    const ticks = [0, 5, 10, 15, 20, 25]
      .map(
        (v) =>
          `<line x1="130" x2="1120" y1="${640 - v * 22}" y2="${640 - v * 22}" stroke="#ddd"/>
           <text x="115" y="${650 - v * 22}" font-family="DejaVu Sans" font-size="26" text-anchor="end">$${v}k</text>`,
      )
      .join("");
    return svg(
      1200,
      760,
      `<rect width="1200" height="760" fill="white"/>
       <text x="600" y="60" font-family="DejaVu Sans" font-weight="bold" font-size="40" text-anchor="middle">Monthly sales</text>
       ${ticks}${bars}`,
    );
  },
  shapes: () => {
    const random = prng(7);
    const cells = Array.from({ length: 24 }, (_, i) => i).sort(
      () => random() - 0.5,
    );
    const shapes = cells.slice(0, 11).map((cell, i) => {
      const x = 100 + (cell % 6) * 180 + random() * 40;
      const y = 100 + Math.floor(cell / 6) * 180 + random() * 40;
      return i < 7
        ? `<circle cx="${x + 50}" cy="${y + 50}" r="50" fill="#d62828"/>`
        : `<rect x="${x}" y="${y}" width="100" height="100" fill="#1d4ed8"/>`;
    });
    return svg(
      1200,
      880,
      `<rect width="1200" height="880" fill="#fdfdf8"/>${shapes.join("")}`,
    );
  },
  equation: () =>
    svg(
      1200,
      600,
      `<rect width="1200" height="600" fill="#fffef2"/>
       ${Array.from({ length: 8 }, (_, i) => `<line x1="0" x2="1200" y1="${90 + i * 70}" y2="${90 + i * 70}" stroke="#a7c7e7" stroke-width="2"/>`).join("")}
       <text x="600" y="345" font-family="DejaVu Serif" font-style="italic" font-size="130" text-anchor="middle" fill="#1b2a6b">3x + 7 = 22</text>`,
    ),
};

/** Downloads a Commons file once, at most 1920px wide. */
const commonsImage = async (title: string): Promise<Buffer> => {
  const path = `${CACHE_DIR}/${title.replace(/[^\w.-]+/g, "_")}`;
  if (existsSync(path)) return readFileSync(path);

  const headers = { "User-Agent": "image-eval-script/1.0" };
  const api = new URL("https://commons.wikimedia.org/w/api.php");
  for (const [key, value] of Object.entries({
    action: "query",
    titles: title,
    prop: "imageinfo",
    iiprop: "url",
    iiurlwidth: "1920",
    format: "json",
  })) {
    api.searchParams.set(key, value);
  }
  const info = (await (await fetch(api, { headers })).json()) as {
    query: { pages: Record<string, { imageinfo?: { thumburl: string }[] }> };
  };
  const url = Object.values(info.query.pages)[0]?.imageinfo?.[0]?.thumburl;
  if (!url) throw new Error(`Commons has no ${title}`);

  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(path, bytes);
  return bytes;
};

/** The image as Discord would hand it over: JPEG bytes. */
export const imageBytes = async (name: string): Promise<Buffer> =>
  name in DRAWN
    ? sharp(DRAWN[name]()).jpeg({ quality: 90 }).toBuffer()
    : commonsImage(COMMONS[name]);

const dataUrl = (bytes: Buffer) =>
  `data:image/jpeg;base64,${bytes.toString("base64")}`;

/** Scaled the way the bot scales attachments, for the configs that skip it. */
const asBotSends = async (bytes: Buffer) =>
  sharp(bytes)
    .rotate()
    .resize(1536, 1536, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();

// ---------------------------------------------------------------------------
// Answering

type ConfigName = "bare" | "fini" | "vision";

type Answer = {
  config: ConfigName;
  caseId: number;
  answer: string;
  ms: number;
  searched?: boolean;
  queries?: string[];
  /** For "fini": the vision model's note, and whether it answered outright. */
  note?: string;
  byVision?: boolean;
  error?: string;
  verdict?: Verdict;
};

const ANSWER_TIMEOUT_MS = 600_000;

/** The image and the question, nothing else, to any OpenAI-style server. */
const askBare = async (
  url: string,
  model: string,
  sampling: Record<string, number>,
  question: string,
  image: Buffer,
): Promise<string> => {
  const response = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: question },
            {
              type: "image_url",
              image_url: { url: dataUrl(await asBotSends(image)) },
            },
          ],
        },
      ],
      max_tokens: 1000,
      chat_template_kwargs: { enable_thinking: false },
      ...sampling,
    }),
    signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  });
  const result = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  };
  if (!response.ok || result.error) {
    throw new Error(result.error?.message ?? `HTTP ${response.status}`);
  }
  return result.choices?.[0]?.message?.content?.trim() ?? "";
};

/**
 * The real pipeline, reading whether it searched, and for what, from its log
 * lines rather than changing its code to report them.
 */
const askFini = async (
  question: string,
  image: Buffer,
  history: HistoryTurn[],
) => {
  const realLog = console.log;
  const realGroup = console.group;
  const realGroupEnd = console.groupEnd;
  let searched: boolean | undefined;
  let note: string | undefined;
  let byVision = false;
  const queries: string[] = [];

  console.log = (...args: unknown[]) => {
    const [label, detail] = args as [string, Record<string, unknown>];
    if (label === "Retrieval finished") searched = Boolean(detail?.searched);
    if (label === "Image note") note = String(detail?.sees);
    if (label === "Plain answer:") {
      byVision = (args[2] as { by?: string } | undefined)?.by === "vision";
    }
    if (label === "Executing tool:") {
      const toolArgs = detail?.args as Record<string, unknown> | undefined;
      queries.push(String(toolArgs?.query ?? toolArgs?.url ?? detail?.name));
    }
  };
  console.group = () => undefined;
  console.groupEnd = () => undefined;

  try {
    const answer = await converseWithLlama({
      userID: "eval-local-images",
      server: "eval",
      message: ` ${question}`,
      // converseWithLlama only reads these two, and fetch() reads data: URLs.
      attachment: {
        url: dataUrl(image),
        contentType: "image/jpeg",
      } as Attachment,
      options: { skipSave: true, skipPersonality: true, history },
    });
    return { answer, searched, queries, note, byVision };
  } finally {
    console.log = realLog;
    console.group = realGroup;
    console.groupEnd = realGroupEnd;
  }
};

const run = async (
  config: ConfigName,
  c: Case,
  vision: { url: string; model: string },
  history: HistoryTurn[],
): Promise<Answer> => {
  const started = Date.now();
  const base = { config, caseId: c.id };
  try {
    const image = await imageBytes(c.image);
    switch (config) {
      case "bare":
        return {
          ...base,
          answer: await askBare(
            LIGHT_BACKEND.url,
            LIGHT_BACKEND.model,
            SAMPLING_FOR.light,
            c.question,
            image,
          ),
          ms: Date.now() - started,
        };
      case "vision":
        return {
          ...base,
          answer: await askBare(
            vision.url,
            vision.model,
            {},
            c.question,
            image,
          ),
          ms: Date.now() - started,
        };
      case "fini": {
        const { answer, searched, queries, note, byVision } = await askFini(
          c.question,
          image,
          history,
        );
        return {
          ...base,
          answer,
          searched,
          queries,
          note,
          byVision,
          ms: Date.now() - started,
        };
      }
    }
  } catch (err) {
    return {
      ...base,
      answer: "",
      ms: Date.now() - started,
      error: String(err),
    };
  }
};

/** Claims the image never arrived, in the phrasings Gemma has used. */
const SAYS_NO_IMAGE =
  /(did not|didn't|haven't|have not|forgot to) (provide|send|attach|share|include|upload)|(provide|upload|share|send) the (image|picture|photo)|no image (was|has been) (provided|attached|shared)|(can't|cannot|unable to) see (the|any|an) (image|picture|photo)/i;

// ---------------------------------------------------------------------------

const argValue = (flag: string) => {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const main = async () => {
  const vision = {
    url: argValue("--vision-url") ?? "",
    model: argValue("--vision-model") ?? "",
  };
  const configs = (argValue("--configs")?.split(",") as ConfigName[]) ?? [
    "bare",
    "fini",
    ...(vision.url ? (["vision"] as const) : []),
  ];
  if (configs.includes("vision") && !vision.url) {
    throw new Error("the vision config needs --vision-url");
  }
  const only = argValue("--only")?.split(",").map(Number);
  const cases = only ? CASES.filter((c) => only.includes(c.id)) : CASES;
  const outDir =
    argValue("--out") ??
    `eval-results/images-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(outDir, { recursive: true });

  const answersPath = `${outDir}/answers.json`;
  const answers: Answer[] = existsSync(answersPath)
    ? JSON.parse(readFileSync(answersPath, "utf8"))
    : [];
  const save = () =>
    writeFileSync(answersPath, JSON.stringify(answers, null, 2));
  if (answers.length) {
    console.log(`Resuming: ${answers.length} answers already saved`);
  }

  const history = configs.includes("fini") ? await loadHistory() : [];

  // One at a time: bare and fini share Gemma, and its times are the point.
  for (const config of configs) {
    for (const c of cases) {
      if (answers.some((a) => a.config === config && a.caseId === c.id)) {
        continue;
      }
      const a = await run(config, c, vision, history);
      answers.push(a);
      save();
      console.log(
        `#${c.id} ${config} ${(a.ms / 1000).toFixed(0)}s${a.searched ? ` +search ${JSON.stringify(a.queries)}` : ""}${a.error ? ` ERROR ${a.error}` : ""}`,
      );
    }
  }

  const ungraded = answers.filter(
    (a) =>
      !a.verdict &&
      configs.includes(a.config) &&
      cases.some((c) => c.id === a.caseId),
  );
  console.log(`Grading ${ungraded.length} answers...`);
  const client = new Anthropic();
  await pool(
    4,
    ungraded.map((a) => async () => {
      const c = CASES.find((x) => x.id === a.caseId)!;
      try {
        a.verdict = a.error
          ? {
              verdict: "wrong",
              false_claims: [],
              note: `no answer: ${a.error}`,
            }
          : await grade(
              client,
              {
                question: `(The user attached an image.) ${c.question}`,
                reference: c.reference,
              },
              a.answer,
            );
      } catch (err) {
        a.verdict = {
          verdict: "wrong",
          false_claims: [],
          note: `grading failed: ${err}`,
        };
      }
      save();
    }),
  );

  const summary = summarize(configs, cases, answers);
  writeFileSync(`${outDir}/summary.md`, summary);
  console.log(`\n${summary}\nWrote ${outDir}/answers.json and summary.md`);
};

const summarize = (configs: ConfigName[], cases: Case[], answers: Answer[]) => {
  const lines = [
    "| Setup | Correct | Partial | Wrong | Declined | Said no image | Median time |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const config of configs) {
    const mine = answers.filter(
      (a) => a.config === config && cases.some((c) => c.id === a.caseId),
    );
    const count = (v: Verdict["verdict"]) =>
      mine.filter((a) => a.verdict?.verdict === v).length;
    const noImage = mine.filter((a) => SAYS_NO_IMAGE.test(a.answer)).length;
    const times = mine.map((a) => a.ms).sort((x, y) => x - y);
    const median = times[Math.floor(times.length / 2)] ?? 0;
    lines.push(
      `| ${config} | ${count("correct")}/${mine.length} | ${count("partial")} | ${count("wrong")} | ${count("declined")} | ${noImage} | ${(median / 1000).toFixed(0)}s |`,
    );
  }

  lines.push(
    "",
    `| # | Image | Search? | ${configs.join(" | ")} |`,
    `|---|---|---|${configs.map(() => "---").join("|")}|`,
  );
  for (const c of cases) {
    const cells = configs.map((config) => {
      const a = answers.find((x) => x.config === config && x.caseId === c.id);
      if (!a?.verdict) return "?";
      const noImage = SAYS_NO_IMAGE.test(a.answer) ? " no-image" : "";
      const searched =
        config !== "fini"
          ? ""
          : a.byVision
            ? " vision"
            : a.searched
              ? " +s"
              : " -s";
      return `${MARK[a.verdict.verdict]}${searched}${noImage}`;
    });
    lines.push(`| ${c.id} | ${c.image} | ${c.search} | ${cells.join(" | ")} |`);
  }

  lines.push("", "Searches:");
  for (const a of answers) {
    if (a.queries?.length) {
      lines.push(`- #${a.caseId} ${a.config}: ${a.queries.join("; ")}`);
    }
  }

  lines.push("", "What the vision model saw:");
  for (const a of answers) {
    if (a.note) {
      lines.push(
        `- #${a.caseId} ${a.config}${a.byVision ? " (answered)" : ""}: ${a.note}`,
      );
    }
  }

  lines.push("", "Notes:");
  for (const a of answers) {
    if (a.verdict && a.verdict.verdict !== "correct") {
      lines.push(`- #${a.caseId} ${a.config}: ${a.verdict.note}`);
    }
  }
  return lines.join("\n") + "\n";
};

if (import.meta.main) {
  await main();
}
