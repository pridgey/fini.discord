import { randomInt } from "crypto";

/**
 * The Christmas takeover, 2026: until the new year, the boss of floor 20 is
 * replaced by one of five Christmas alt arts. A short visual novel scene plays,
 * then the fight, and whoever beats it gets the card. A run that slips past it
 * with a ward meets it again on each boss floor until it's beaten.
 *
 * The cards are inactive and in no set, so this is the only way to get one.
 * Everything particular to the event is here: which cards, what they say, how
 * each line is framed, and when it ends. The engine only knows that a boss can
 * be a guest with a scene (`takeOver` in `dungeon.ts`).
 */

export const HOLIDAY = {
  /** The first floor that gets taken over, and a boss floor. */
  floor: 20,
  /** Midnight in Denver as January 1 begins. A fight already begun still counts. */
  ends: new Date("2027-01-01T00:00:00-07:00"),
} as const;

/** Where a line's picture is framed: a point on the art, and how close in. */
export type Shot = { x: number; y: number; zoom: number };

export type SceneLine = {
  /** Who is talking, or null for the narrator. */
  who: string | null;
  text: string;
  /** What of the card's art to show. Absent, the room is still dark. */
  shot?: Shot;
};

export type ScenePart = "intro" | "rematch" | "beaten";

type Script = Record<ScenePart, SceneLine[]>;

const line = (who: string | null, text: string, shot?: Shot): SceneLine => ({
  who,
  text,
  ...(shot ? { shot } : {}),
});

const FRIEREN = {
  wide: { x: 0.5, y: 0.45, zoom: 1 },
  legs: { x: 0.6, y: 0.62, zoom: 1 },
  close: { x: 0.45, y: 0.42, zoom: 1.35 },
};
const OKARUN = {
  wide: { x: 0.5, y: 0.32, zoom: 1 },
  okarun: { x: 0.33, y: 0.36, zoom: 1.5 },
  momo: { x: 0.64, y: 0.24, zoom: 1.5 },
};
const ALPHONSE = {
  wide: { x: 0.5, y: 0.38, zoom: 1 },
  al: { x: 0.74, y: 0.33, zoom: 1.35 },
  ed: { x: 0.36, y: 0.78, zoom: 1.35 },
};
const SONIC = {
  wide: { x: 0.5, y: 0.5, zoom: 1 },
  both: { x: 0.5, y: 0.75, zoom: 1.3 },
  sonic: { x: 0.44, y: 0.74, zoom: 1.7 },
  amy: { x: 0.58, y: 0.74, zoom: 1.7 },
};
const NANAMI = {
  wide: { x: 0.45, y: 0.36, zoom: 1 },
  close: { x: 0.42, y: 0.44, zoom: 1.4 },
};

/** Each card's scene, by `v2_card_definition` id. */
export const HOLIDAY_SCRIPTS: Record<string, Script> = {
  // Frieren
  wh5qsdbzxxmtm94: {
    intro: [
      line(
        null,
        "Floor {floor}. The torches are out, and the air smells like pine.",
      ),
      line(
        null,
        "A Christmas tree. A pile of presents. One of the presents has legs.",
        FRIEREN.legs,
      ),
      line("Frieren", "It's dark. I can't see anything.", FRIEREN.close),
      line(
        "Frieren",
        "It was a 99% chance of being a mimic. But what if it was the other one percent?",
        FRIEREN.close,
      ),
      line(
        "Frieren",
        "Is someone there? If you want the presents, you'll have to get past me.",
        FRIEREN.wide,
      ),
    ],
    rematch: [
      line(
        "Frieren",
        "Oh, it's you again. I got out. Then I found another present.",
        FRIEREN.close,
      ),
      line(
        "Frieren",
        "This one was a mimic too. Let's finish our fight.",
        FRIEREN.wide,
      ),
    ],
    beaten: [
      line(
        "Frieren",
        "You're strong. Train for another hundred years and you'll be stronger.",
        FRIEREN.close,
      ),
      line(
        "Frieren",
        "Here, take one. I'm almost certain it isn't a mimic.",
        FRIEREN.wide,
      ),
    ],
  },
  // Okarun
  cmprondw35dorf6: {
    intro: [
      line(null, "Floor {floor}. Something is jingling in the dark."),
      line("Momo", "Merry Christmas! Hand over your presents!", OKARUN.momo),
      line(
        "Okarun",
        "W-wait, I'm pretty sure we're supposed to be giving them out!",
        OKARUN.okarun,
      ),
      line("Momo", "Then why are you dressed as a reindeer?", OKARUN.momo),
      line(
        "Okarun",
        "Because you told me to! Um, sorry about this. I think we have to fight you now.",
        OKARUN.wide,
      ),
    ],
    rematch: [
      line("Momo", "Hey! You can't just sneak past Santa!", OKARUN.momo),
      line(
        "Okarun",
        "We ran all the way down here... in costume... Can we please settle this?",
        OKARUN.wide,
      ),
    ],
    beaten: [
      line(
        "Okarun",
        "We lost... Does that mean I can take the antlers off?",
        OKARUN.okarun,
      ),
      line(
        "Momo",
        "Nope! But you won fair and square, so this one's yours. Merry Christmas!",
        OKARUN.wide,
      ),
    ],
  },
  // Alphonse Elric
  shmdfz1bcn0dyin: {
    intro: [
      line(
        null,
        "Floor {floor}. You hear snoring, and a suit of armor trying very hard not to clank.",
      ),
      line(
        "Alphonse",
        "Shh! Please keep it down. My brother finally fell asleep.",
        ALPHONSE.al,
      ),
      line(
        "Edward",
        "Zzz... who are you calling... stocking stuffer sized... zzz...",
        ALPHONSE.ed,
      ),
      line(
        "Alphonse",
        "We have a whole sack of presents to deliver tonight, so I can't let you through.",
        ALPHONSE.wide,
      ),
      line("Alphonse", "Sorry! I'll fight as quietly as I can.", ALPHONSE.al),
    ],
    rematch: [
      line(
        "Alphonse",
        "There you are! You left before we finished.",
        ALPHONSE.al,
      ),
      line(
        "Alphonse",
        "I carried Brother down all those stairs, and he's still asleep. So, quietly: round two!",
        ALPHONSE.wide,
      ),
    ],
    beaten: [
      line(
        "Alphonse",
        "Wow, you're really good! And you didn't even wake him up.",
        ALPHONSE.al,
      ),
      line(
        "Alphonse",
        "Equivalent exchange: one good fight for one Christmas present. Here you go!",
        ALPHONSE.wide,
      ),
    ],
  },
  // Sonic The Hedgehog
  "9ray8cka88n3hho": {
    intro: [
      line(
        null,
        "Floor {floor}. You take one step and your foot slides. Is that ice?",
      ),
      line(
        null,
        "The dungeon opens onto a skating rink. A blue blur laps you twice.",
        SONIC.wide,
      ),
      line(
        "Sonic",
        "There you are! I did four hundred laps waiting for you.",
        SONIC.sonic,
      ),
      line("Amy", "Sonic! You said this was our skate!", SONIC.amy),
      line(
        "Sonic",
        "It is, Amy! Right after I race this challenger. Ready? Try to keep up!",
        SONIC.both,
      ),
    ],
    rematch: [
      line(
        "Sonic",
        "What took you so long? I've been down here for ages!",
        SONIC.sonic,
      ),
      line(
        "Sonic",
        "You slipped past me once. That's my move! Rematch, right now!",
        SONIC.both,
      ),
    ],
    beaten: [
      line(
        "Sonic",
        "Whoa, nice moves! I slipped, though. You saw that, right? Ice.",
        SONIC.sonic,
      ),
      line(
        "Sonic",
        "Here, you earned this one. Merry Christmas! See you next lap!",
        SONIC.both,
      ),
    ],
  },
  // Kento Nanami
  g2u1stss9kpf922: {
    intro: [
      line(
        null,
        "Floor {floor}. A string of colored lights flickers on in the dark.",
      ),
      line("Nanami", "Please mind the cord.", NANAMI.close),
      line(
        "Nanami",
        "I was told decorating this floor would take ten minutes. That was three hours ago.",
        NANAMI.wide,
      ),
      line(
        "Nanami",
        "My shift ended at six. Everything since has been overtime.",
        NANAMI.close,
      ),
      line("Nanami", "So let's keep this brief.", NANAMI.close),
    ],
    rematch: [
      line(
        "Nanami",
        "You again. I was told this floor needed decorating as well.",
        NANAMI.close,
      ),
      line(
        "Nanami",
        "Leaving work unfinished only creates more of it. Shall we?",
        NANAMI.wide,
      ),
    ],
    beaten: [
      line("Nanami", "Good. That means I can go home.", NANAMI.close),
      line(
        "Nanami",
        "This was in the box with the ornaments. Take it. Happy holidays.",
        NANAMI.wide,
      ),
    ],
  },
};

export const holidayOn = (now: Date = new Date()): boolean =>
  now < HOLIDAY.ends;

/**
 * Whether a run walking in to face a boss meets a Christmas card there: from
 * the takeover floor down, until it has won one. One card a run.
 */
export const guestDue = (
  run: { depth: number; gifts?: string[] },
  now: Date = new Date(),
): boolean =>
  run.depth >= HOLIDAY.floor && !run.gifts?.length && holidayOn(now);

/**
 * A scene's lines, as said on the floor it plays on. Empty for a card without
 * a script.
 */
export const sceneLines = (
  card: string,
  part: ScenePart,
  floor: number,
): SceneLine[] =>
  (HOLIDAY_SCRIPTS[card]?.[part] ?? []).map((line) => ({
    ...line,
    text: line.text.replace("{floor}", String(floor)),
  }));

/**
 * Which card takes the floor: one the player doesn't have yet while there is
 * one, so coming back is how the five are collected; after that, any of them.
 */
export const pickHolidayCard = <T extends { id?: string }>(
  cards: T[],
  owned: ReadonlySet<string>,
  roll: (max: number) => number = randomInt,
): T | null => {
  const missing = cards.filter((card) => !owned.has(card.id ?? ""));
  const open = missing.length > 0 ? missing : cards;
  return open.length > 0 ? open[roll(open.length)] : null;
};
