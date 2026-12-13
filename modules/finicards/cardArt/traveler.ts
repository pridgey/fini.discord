import { EVENT_PURPLE, GOLD } from "./dungeonScene";

/**
 * The traveler the player rescued (the Stranded Traveler event, or a
 * Traveler's Brooch), drawn rather than loaded: a hooded figure with a lantern
 * and a walking staff under a night sky.
 *
 * Drawn on a 60 × 80 grid and scaled into the box it's given; `id` keeps its
 * gradients apart from anything else in the same image.
 */
export const travelerPortrait = (
  x: number,
  y: number,
  width: number,
  height: number,
  id = "traveler",
): string => {
  const scale = Math.min(width / 60, height / 80);
  const dx = x + (width - 60 * scale) / 2;
  const dy = y + (height - 80 * scale) / 2;
  const cloak = "#3b2f63";
  const cloakShade = "#2a2148";
  const stars: [number, number, number][] = [
    [8, 9, 0.7],
    [19, 5, 0.5],
    [41, 7, 0.8],
    [53, 14, 0.5],
    [6, 24, 0.4],
    [50, 27, 0.6],
  ];

  return [
    `<defs>`,
    `<linearGradient id="${id}-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1638"></stop><stop offset="1" stop-color="#3a2a5c"></stop></linearGradient>`,
    `<radialGradient id="${id}-glow"><stop offset="0" stop-color="${GOLD}" stop-opacity="0.75"></stop><stop offset="1" stop-color="${GOLD}" stop-opacity="0"></stop></radialGradient>`,
    `<clipPath id="${id}-clip"><rect x="0" y="0" width="60" height="80" rx="5"></rect></clipPath>`,
    `</defs>`,
    `<g transform="translate(${dx} ${dy}) scale(${scale})">`,
    `<g clip-path="url(#${id}-clip)">`,
    `<rect width="60" height="80" fill="url(#${id}-sky)"></rect>`,
    // A crescent moon and a few stars.
    `<circle cx="47" cy="15" r="6" fill="#fff4cf" fill-opacity="0.9"></circle>`,
    `<circle cx="49.5" cy="13" r="5.2" fill="#1f183d"></circle>`,
    ...stars.map(
      ([sx, sy, r]) =>
        `<circle cx="${sx}" cy="${sy}" r="${r}" fill="#ffffff" fill-opacity="0.75"></circle>`,
    ),
    // Far hills, then the near ground.
    `<path d="M0 62 Q14 54 28 60 T60 57 V80 H0 Z" fill="#241c40"></path>`,
    `<path d="M0 72 Q30 66 60 71 V80 H0 Z" fill="#161229"></path>`,
    // The lantern's glow, behind the figure.
    `<circle cx="15" cy="55" r="13" fill="url(#${id}-glow)"></circle>`,
    // Walking staff.
    `<path d="M46 31 L49.5 76" stroke="#8a6a45" stroke-width="2.2" stroke-linecap="round"></path>`,
    `<circle cx="45.8" cy="30" r="2.3" fill="#a5835a"></circle>`,
    // Bedroll over the shoulder.
    `<rect x="35" y="28" width="12" height="6" rx="3" fill="#7a4e3a" transform="rotate(-18 41 31)"></rect>`,
    // Cloak, with a fold of shade down one side.
    `<path d="M30 21 C21 22 18 33 17 44 L13 75 H47 L43 44 C42 33 39 22 30 21 Z" fill="${cloak}"></path>`,
    `<path d="M30 30 C36 36 39 50 41 75 H47 L43 44 C42 34 38 27 30 30 Z" fill="${cloakShade}"></path>`,
    // Scarf.
    `<path d="M22.5 36 Q30 40 37.5 36 L37 40 Q30 44 23 40 Z" fill="#c0504d"></path>`,
    `<path d="M33 40 L35.5 50 L32 49 Z" fill="#a8403e"></path>`,
    // Hood, and the face in its shadow, lit warm from below.
    `<path d="M30 12 C20 12 19 24 21 35 Q30 39 39 35 C41 24 40 12 30 12 Z" fill="${cloak}"></path>`,
    `<ellipse cx="30" cy="27" rx="6.2" ry="7.4" fill="#120e22"></ellipse>`,
    `<path d="M25 29 Q30 36 35 29 Q34 34.5 30 35 Q26 34.5 25 29 Z" fill="#e0a77e" fill-opacity="0.85"></path>`,
    `<circle cx="27.6" cy="26.5" r="0.9" fill="${GOLD}"></circle>`,
    `<circle cx="32.4" cy="26.5" r="0.9" fill="${GOLD}"></circle>`,
    // The arm out, holding the lantern.
    `<path d="M22 42 Q17 47 16 50" stroke="${cloak}" stroke-width="4.2" stroke-linecap="round" fill="none"></path>`,
    `<path d="M15.5 49 V51.5" stroke="#d8c39a" stroke-width="0.8"></path>`,
    `<rect x="12.5" y="51.5" width="6" height="7.5" rx="1.2" fill="${GOLD}"></rect>`,
    `<rect x="13.8" y="53" width="3.4" height="4.5" rx="0.6" fill="#fff4cf"></rect>`,
    `<path d="M12 51.5 H19 M12 59 H19" stroke="#8a6a45" stroke-width="0.9" stroke-linecap="round"></path>`,
    `</g>`,
    `<rect x="0.5" y="0.5" width="59" height="79" rx="4.5" fill="none" stroke="${EVENT_PURPLE}" stroke-opacity="0.5"></rect>`,
    `</g>`,
  ].join("");
};
