import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import {
  buildVisualNovelSvg,
  shotWindow,
} from "../../modules/finicards/cardArt/visualNovel";
import {
  advanceScene,
  chooseDoor,
  createRun,
  playFight,
  takeOver,
  type DungeonState,
  type RoomSource,
} from "../../modules/finicards/dungeon";
import {
  HOLIDAY,
  HOLIDAY_SCRIPTS,
  guestDue,
  holidayOn,
  pickHolidayCard,
  sceneLines,
} from "../../modules/finicards/holiday";
import type { BattleCard } from "../../modules/finicards/types";
import { composeDungeonMessage } from "../../modules/finicards/ui/dungeonMessage";

const FRIEREN = "wh5qsdbzxxmtm94";

const card = (id: string, stats: [number, number, number]): BattleCard => ({
  instanceId: id,
  definitionId: id,
  name: id,
  series: "Test",
  rarity: "full_art",
  type: "wit",
  stats: { power: stats[0], wit: stats[1], heart: stats[2] },
  keyword: "",
  foil: false,
  tags: [],
  cost: 3,
});

const guest = { ...card(FRIEREN, [4, 10, 1]), name: "Frieren" };
const source: RoomSource = {
  pool: [card("a", [5, 5, 5]), card("b", [5, 5, 5])],
  random: () => 0.5,
};

/** A run that has just had floor 20 taken over. */
const taken = (): DungeonState => {
  const run = createRun(source)!;
  return takeOver({ ...run, depth: HOLIDAY.floor, wards: 0 }, guest, source);
};
const ready = () => advanceScene(taken(), 5, true);

const messageOf = (progress: DungeonState) =>
  JSON.stringify(
    composeDungeonMessage(
      {
        runId: "run",
        userId: "u",
        playerName: "P",
        state: "active",
        entryFee: 0,
        progress,
        hand: [{ card: card("mine", [5, 5, 5]), index: 0 }],
      },
      { scene: null, hand: null },
    ).components,
  );

describe("the Christmas takeover", () => {
  // The event is over, so these run on a day it was on.
  beforeAll(() => {
    setSystemTime(new Date("2026-12-28T00:00:00Z"));
  });
  afterAll(() => {
    setSystemTime();
  });

  it("ends at midnight in Denver as January 1 begins", () => {
    expect(holidayOn(new Date("2027-01-01T06:59:59Z"))).toBe(true);
    expect(holidayOn(new Date("2027-01-01T07:00:00Z"))).toBe(false);
  });

  it("sends a card the player is missing, and any of them once they have all", () => {
    const cards = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const first = () => 0;
    expect(pickHolidayCard(cards, new Set(["a", "c"]), first)?.id).toBe("b");
    expect(pickHolidayCard(cards, new Set(["a", "b", "c"]), first)?.id).toBe(
      "a",
    );
    expect(pickHolidayCard([], new Set(), first)).toBeNull();
  });

  it("puts the card in the room as a boss, under its own name", () => {
    const { room, scene, path } = taken();
    expect(room).toMatchObject({ kind: "fight", tier: "boss", guest: FRIEREN });
    if (room.kind !== "fight") throw new Error("not a fight");
    expect(room.enemy.name).toBe("Frieren");
    expect(room.preview).toBeUndefined();
    // As strong as any boss this deep: more than its printed 15.
    const total = Object.values(room.enemy.stats).reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(15);
    expect(scene).toEqual({ card: FRIEREN, part: "intro", at: 0 });
    expect(path.at(-1)?.room).toEqual({
      kind: "fight",
      tier: "boss",
      type: "wit",
    });
  });

  it("holds the fight until the scene is over", () => {
    const strong = card("strong", [99, 99, 99]);
    expect(() => playFight(taken(), strong, source)).toThrow(
      "Finish the scene",
    );
    const second = advanceScene(taken(), 5);
    expect(second.scene?.at).toBe(1);
    expect(second.step).toBe(taken().step + 1);
    expect(ready().scene).toBeUndefined();
    expect(() => playFight(ready(), strong, source)).not.toThrow();
  });

  it("gives the card, instead of the usual drop, for a win only", () => {
    const won = playFight(ready(), card("strong", [99, 99, 99]), source);
    expect(won.result).toBe("won");
    expect(won.state.gifts).toEqual([FRIEREN]);
    // The card keeps the ability it fought with, and a boss always has one.
    const { room } = ready();
    if (room.kind !== "fight") throw new Error("not a fight");
    expect(room.enemy.keyword).not.toBe("");
    expect(won.state.giftKeywords).toEqual({ [FRIEREN]: room.enemy.keyword });
    expect(won.state.loot).toEqual([]);
    expect(won.state.bossesWon).toBe(1);
    expect(won.state.scene).toEqual({ card: FRIEREN, part: "beaten", at: 0 });

    const weak = card("weak", [0, 0, 0]);
    expect(playFight(ready(), weak, source).state.gifts).toBeUndefined();
    const warded = playFight({ ...ready(), wards: 1 }, weak, source);
    expect(warded.result).toBe("warded");
    expect(warded.state.gifts).toBeUndefined();
    expect(warded.state.scene).toBeUndefined();
  });

  it("lets the run go on to floor 21 as normal", () => {
    const { state } = playFight(ready(), card("strong", [99, 99, 99]), source);
    expect(() => chooseDoor(state, 0)).toThrow("Finish the scene");
    const on = chooseDoor(advanceScene(state, 2, true), 0);
    expect(on.depth).toBe(HOLIDAY.floor + 1);
    expect(on.gifts).toEqual([FRIEREN]);
    if (on.room.kind === "fight") expect(on.room.guest).toBeUndefined();
  });

  it("brings back a guest slipped past, until it's beaten", () => {
    const weak = card("weak", [0, 0, 0]);
    const strong = card("strong", [99, 99, 99]);
    const past = playFight({ ...ready(), wards: 1 }, weak, source).state;
    expect(past.rival).toBe(FRIEREN);
    expect(guestDue(past)).toBe(true);
    expect(messageOf(past)).toContain("waiting at the next boss");

    const back = takeOver({ ...past, depth: 25, phase: "room" }, guest, source);
    expect(back.scene).toEqual({ card: FRIEREN, part: "rematch", at: 0 });
    expect(messageOf(back)).toContain("you again");

    const won = playFight(advanceScene(back, 2, true), strong, source).state;
    expect(won.gifts).toEqual([FRIEREN]);
    expect(won.rival).toBeUndefined();
    expect(guestDue({ ...won, depth: 30 })).toBe(false);
    expect(messageOf(advanceScene(won, 2, true))).not.toContain("next boss.");
  });

  it("is due from floor 20 on, once a run, until the new year", () => {
    const now = new Date("2026-12-28T00:00:00Z");
    expect(guestDue({ depth: 15 }, now)).toBe(false);
    expect(guestDue({ depth: 20 }, now)).toBe(true);
    expect(guestDue({ depth: 25 }, now)).toBe(true);
    expect(guestDue({ depth: 25, gifts: [FRIEREN] }, now)).toBe(false);
    expect(guestDue({ depth: 20 }, HOLIDAY.ends)).toBe(false);
  });

  it("names the floor a scene plays on", () => {
    expect(sceneLines(FRIEREN, "intro", 25)[0].text).toStartWith("Floor 25.");
  });

  it("shows only the scene while it plays, then the fight", () => {
    const playing = messageOf(taken());
    expect(playing).toContain("smells like pine");
    expect(playing).toContain(":next");
    expect(playing).toContain(":skip");
    expect(playing).not.toContain("Walk out");
    const last = messageOf({
      ...taken(),
      scene: { card: FRIEREN, part: "intro", at: 4 },
    });
    expect(last).toContain("Fight!");
    expect(messageOf(ready())).toContain("has taken over this floor");
  });

  it("can't strand a run on a scene whose script is gone", () => {
    const message = messageOf({
      ...taken(),
      scene: { card: "gone", part: "intro", at: 0 },
    });
    expect(message).toContain("Fight!");
    const state = {
      ...taken(),
      scene: { card: "gone", part: "intro" as const, at: 0 },
    };
    expect(advanceScene(state, 0).scene).toBeUndefined();
  });

  it("fits every line of every script in its box, uncut", () => {
    const type = "wit" as const;
    for (const script of Object.values(HOLIDAY_SCRIPTS))
      for (const lines of Object.values(script))
        lines.forEach((line, at) => {
          const svg = buildVisualNovelSvg({
            line,
            at,
            of: lines.length,
            card: { type },
          });
          expect(svg).not.toContain("…");
        });
  });

  it("keeps every shot inside its picture", () => {
    for (const [width, height] of [
      [850, 1292],
      [850, 504],
      [850, 928],
    ])
      for (const script of Object.values(HOLIDAY_SCRIPTS))
        for (const { shot } of Object.values(script).flat()) {
          if (!shot) continue;
          const view = shotWindow({ width, height }, shot);
          expect(view.left).toBeGreaterThanOrEqual(0);
          expect(view.top).toBeGreaterThanOrEqual(0);
          expect(view.left + view.width).toBeLessThanOrEqual(width);
          expect(view.top + view.height).toBeLessThanOrEqual(height);
        }
  });
});
