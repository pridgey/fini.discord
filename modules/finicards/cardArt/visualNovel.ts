import sharp from "sharp";
import type { SceneLine, Shot } from "../holiday";
import type { BattleCard } from "../types";
import { loadArt, resolveArtSource } from "./generateCardImage";
import { TYPE_PALETTES } from "./palettes";
import { n, text } from "./dungeonScene";
import { estimateWidth, wrapToWidth } from "./svgText";

/**
 * One line of a visual novel scene: the card's art filling the frame, snow, and
 * a dialogue box with whoever is talking. A line without a shot is the room
 * before the lights come on.
 */

const FRAME = { width: 380, height: 214 };
const BOX = { x: 12, y: 156, width: 356, height: 48 };
export const VISUAL_NOVEL_WIDTH = 1140;
export const VISUAL_NOVEL_FILE = "dungeon-story.png";

const BULBS = ["#ff5d5d", "#ffd166", "#5fd38a", "#6ab7ff"];

/** Snow, scattered the same way every time a line is drawn. */
const snow = (seed: number): string =>
  Array.from({ length: 34 }, (_, index) => {
    const roll = (salt: number) =>
      Math.abs(Math.sin((index + 1) * 12.9898 + seed * 4.1 + salt) * 43758.5) %
      1;
    const x = roll(1) * FRAME.width;
    const y = roll(2) * BOX.y;
    const radius = 0.6 + (index % 4) * 0.35;
    return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(radius)}" fill="#ffffff" fill-opacity="${n(0.35 + (index % 3) * 0.2)}"></circle>`;
  }).join("");

/** A string of lights hung across the top of the frame. */
const lights = (): string => {
  const span = FRAME.width / 4;
  const wire = Array.from(
    { length: 4 },
    (_, index) => `Q${n(span * (index + 0.5))} 22 ${n(span * (index + 1))} 4`,
  ).join(" ");
  const bulbs = Array.from({ length: 24 }, (_, index) => {
    const x = (index + 0.5) * (FRAME.width / 24);
    const t = (x % span) / span;
    const y = 4 + 4 * 9 * t * (1 - t) + 3;
    const colour = BULBS[index % BULBS.length];
    return `<circle cx="${n(x)}" cy="${n(y)}" r="6" fill="${colour}" fill-opacity="0.22"></circle><ellipse cx="${n(x)}" cy="${n(y)}" rx="1.8" ry="2.6" fill="${colour}"></ellipse>`;
  }).join("");
  return `<path d="M0 4 ${wire}" fill="none" stroke="#12331f" stroke-width="1.2"></path>${bulbs}`;
};

export type VisualNovelInput = {
  line: SceneLine;
  /** This line's place in its scene, from 0, and how many there are. */
  at: number;
  of: number;
  card: Pick<BattleCard, "type" | "artUrl" | "legacyCard" | "artAdjust">;
};

/** The line's SVG. Exported for tests; `renderVisualNovel` is the caller's. */
export const buildVisualNovelSvg = (
  { line, at, of, card }: VisualNovelInput,
  art: string | null = null,
): string => {
  const accent = TYPE_PALETTES[card.type].bright;
  const size = 12.5;
  const words = wrapToWidth(line.text, BOX.width - 28, 2, { fontSize: size });
  const plate = line.who ? estimateWidth(line.who, 11, 0.3, true) + 20 : 0;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${FRAME.width}" height="${FRAME.height}" viewBox="0 0 ${FRAME.width} ${FRAME.height}" font-family="Archivo, sans-serif">`,
    `<defs><clipPath id="frame"><rect width="${FRAME.width}" height="${FRAME.height}" rx="10"></rect></clipPath>`,
    `<radialGradient id="night" cx="0.5" cy="0.35" r="0.8"><stop offset="0" stop-color="#25294a"></stop><stop offset="1" stop-color="#07080f"></stop></radialGradient>`,
    `<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#07080f" stop-opacity="0"></stop><stop offset="1" stop-color="#07080f" stop-opacity="0.85"></stop></linearGradient></defs>`,
    `<g clip-path="url(#frame)">`,
    `<rect width="${FRAME.width}" height="${FRAME.height}" fill="url(#night)"></rect>`,
    art
      ? `<image width="${FRAME.width}" height="${FRAME.height}" preserveAspectRatio="xMidYMid slice" xlink:href="${art}"></image>`
      : "",
    `<rect width="${FRAME.width}" height="${FRAME.height}" fill="url(#fade)"></rect>`,
    snow(at),
    art ? "" : lights(),
    `<rect x="${BOX.x}" y="${BOX.y}" width="${BOX.width}" height="${BOX.height}" rx="8" fill="#0b0c16" fill-opacity="0.86" stroke="${line.who ? accent : "#ffffff"}" stroke-opacity="${line.who ? 0.9 : 0.3}" stroke-width="1.2"></rect>`,
    line.who
      ? `<rect x="${BOX.x + 10}" y="${BOX.y - 10}" width="${n(plate)}" height="19" rx="6" fill="#0b0c16" stroke="${accent}" stroke-width="1.2"></rect>${text(BOX.x + 20, BOX.y + 3.6, line.who, { size: 11, weight: 800, spacing: 0.3, fill: accent })}`
      : "",
    ...words.map((row, index) =>
      text(BOX.x + 14, BOX.y + 24 + index * 15, row, {
        size,
        weight: 500,
        opacity: line.who ? 1 : 0.82,
      }),
    ),
    ...Array.from(
      { length: of },
      (_, index) =>
        `<circle cx="${n(BOX.x + BOX.width - 10 - (of - 1 - index) * 7)}" cy="${BOX.y + 7}" r="1.8" fill="#ffffff" fill-opacity="${index === at ? 0.95 : 0.28}"></circle>`,
    ),
    `</g></svg>`,
  ].join("");
};

/** The part of the art a shot frames, its subject held clear of the box. */
export const shotWindow = (
  art: { width: number; height: number },
  shot: Shot,
): { left: number; top: number; width: number; height: number } => {
  const ratio = FRAME.width / FRAME.height;
  const widest = Math.min(art.width, art.height * ratio);
  const width = Math.floor(widest / Math.max(1, shot.zoom));
  const height = Math.min(art.height, Math.floor(width / ratio));
  const clamp = (value: number, max: number) =>
    Math.round(Math.min(Math.max(value, 0), max));
  return {
    left: clamp(shot.x * art.width - width / 2, art.width - width),
    top: clamp(shot.y * art.height - height * 0.36, art.height - height),
    width,
    height,
  };
};

const frameArt = async (
  card: VisualNovelInput["card"],
  shot: Shot,
): Promise<string | null> => {
  const art = await loadArt(
    await resolveArtSource({
      art_url: card.artUrl,
      legacy_card: card.legacyCard,
      art_adjust: card.artAdjust,
    }),
  );
  if (!art) return null;
  const { width = 0, height = 0 } = await sharp(art).metadata();
  if (!width || !height) return null;
  const jpeg = await sharp(art)
    .extract(shotWindow({ width, height }, shot))
    .resize({ width: VISUAL_NOVEL_WIDTH })
    .flatten({ background: "#07080f" })
    .jpeg({ quality: 92 })
    .toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
};

/** Renders a line. Null if it can't be drawn; the message says it in text. */
export const renderVisualNovel = async (
  input: VisualNovelInput,
): Promise<Buffer | null> => {
  try {
    const { shot } = input.line;
    const art = shot ? await frameArt(input.card, shot) : null;
    return await sharp(Buffer.from(buildVisualNovelSvg(input, art)), {
      density: 300,
    })
      .resize({ width: VISUAL_NOVEL_WIDTH })
      .png()
      .toBuffer();
  } catch (error) {
    console.error("Couldn't render a dungeon story scene:", error);
    return null;
  }
};
