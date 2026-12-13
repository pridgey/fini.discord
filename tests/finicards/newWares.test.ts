import { describe, expect, it } from "bun:test";
import {
  applyEffect,
  buffedCard,
  createRun,
  generateShop,
  modsOf,
  playFight,
  previewRound,
  primeTonic,
  tonicStock,
  wareNamed,
  type DungeonState,
  type FightRoom,
} from "../../modules/finicards/dungeon";
import { withDungeonBoon } from "../../modules/finicards/boons";
import { ITEMS } from "../../modules/finicards/items";
import { parseUseChoice } from "../../modules/finicards/ui/dungeonMessage";
import type { BattleCard } from "../../modules/finicards/types";
import type { CardType } from "../../types/PocketbaseTablesV2";

const card = (id: string, type: CardType, stats: [number, number, number]): BattleCard => ({
  instanceId: id,
  definitionId: `def-${id}`,
  name: `Card ${id}`,
  series: "Test",
  rarity: "common",
  type,
  stats: { power: stats[0], wit: stats[1], heart: stats[2] },
  keyword: "",
  foil: false,
  tags: [],
  cost: 2,
});
const strong = card("a", "power", [12, 2, 1]);
const weak = card("w", "power", [1, 1, 1]);
const enemy = card("e", "power", [6, 6, 6]);
const POOL = [enemy];
const source = { pool: POOL, random: () => 0.5 };

const run = (tier: FightRoom["tier"] = "normal", extra: Partial<DungeonState> = {}) => ({
  ...createRun(source)!,
  wards: 0,
  room: { kind: "fight", tier, enemy, geld: 10 } as FightRoom,
  ...extra,
});

describe("the new shop wares", () => {
  it("are all on the shelves, and every starter boon finds its ware", () => {
    for (const name of [
      "Rally Banner",
      "Glass Cannon",
      "Bounty Poster",
      "Second Wind",
      "Echo Stone",
      "Double or Nothing",
    ])
      expect(wareNamed(name)).toBeDefined();
    for (const item of ITEMS.filter((each) => each.ware))
      expect(wareNamed(item.ware!)).toBeDefined();
  });

  it("turn a lost fight into a stalemate with a second wind, before a ward", () => {
    const outcome = playFight(run("normal", { secondWinds: 1, wards: 1 }), weak, source);
    expect(outcome.result).toBe("stalemate");
    expect(outcome.state.secondWinds).toBe(0);
    expect(outcome.state.wards).toBe(1);
    expect(outcome.state.recap?.result).toBe("stalemate");
    expect(outcome.state.room.kind).toBe("fight");
  });

  it("double an elite's geld with a bounty, and leave a plain fight's alone", () => {
    const plain = playFight(run("normal", { bounties: 1 }), strong, source).state;
    expect(plain.geld).toBe(10);
    expect(plain.bounties).toBe(1);
    const elite = playFight(run("elite", { bounties: 1 }), strong, source).state;
    expect(elite.geld).toBe(20);
    expect(elite.bounties).toBe(0);
  });

  it("keep the next card ready with an echo", () => {
    const echoed = playFight(run("normal", { echoes: 1 }), strong, source).state;
    expect(echoed.readyAt[strong.instanceId]).toBeUndefined();
    expect(echoed.echoes).toBe(0);
    expect(echoed.recap?.lines.join("\n")).toContain("Echo Stone");
    const rested = playFight(run(), strong, source).state;
    expect(rested.readyAt[strong.instanceId]).toBeDefined();
  });

  it("flip for twice the price, as priced at its depth", () => {
    const heads = run();
    applyEffect(heads, { kind: "gamble", win: 24 }, { pool: [], random: () => 0.1 });
    expect(heads.geld).toBe(24);
    const tails = run();
    applyEffect(tails, { kind: "gamble", win: 24 }, { pool: [], random: () => 0.9 });
    expect(tails.geld).toBe(0);
    // Every coin flip on a shelf pays twice its own price.
    for (let depth = 1; depth < 40; depth += 7) {
      for (let seed = 0; seed < 20; seed++) {
        let n = seed;
        const shop = generateShop([], () => ((n = (n * 16807 + 7) % 2147483647) / 2147483647), undefined, depth);
        for (const offer of shop.offers)
          if (offer.effect.kind === "gamble")
            expect(offer.effect.win).toBe(offer.price * 2);
      }
    }
  });

  it("let a glass cannon take stats down, never below nothing", () => {
    const glass = wareNamed("Glass Cannon")!;
    const state = run();
    applyEffect(state, glass.effect);
    const cannon = buffedCard(card("g", "power", [5, 1, 3]), modsOf(state));
    expect(cannon.stats).toEqual({ power: 9, wit: 0, heart: 1 });
  });
});

describe("starter boons", () => {
  it("start a run with their ware in play, and say so", () => {
    const pockets = withDungeonBoon(run(), "boon_start_pockets");
    expect(modsOf(pockets).geld).toBe(25);
    expect(pockets.recap?.lines[0]).toContain("you start with **Deep Pockets**");
    expect(withDungeonBoon(run(), "boon_start_wind").secondWinds).toBe(1);
    expect(withDungeonBoon(run(), "boon_start_echo").echoes).toBe(1);
    expect(modsOf(withDungeonBoon(run(), "boon_start_hands")).cooldown).toBe(-1);
  });
});

describe("the traveler's brooch", () => {
  const at = (roll: number) => ({ pool: POOL, hand: [weak], random: () => roll });
  const brooched = (extra: Partial<DungeonState> = {}) =>
    withDungeonBoon(run("normal", extra), "boon_travelers_brooch");

  it("brings the traveler for the whole run, and says so", () => {
    const state = brooched();
    expect(state.brooch).toBe(true);
    expect(state.recap?.lines[0]).toContain("Traveler's Brooch");
  });

  it("wins a lost fight when its chance comes up, and is never spent", () => {
    const first = playFight(brooched({ wards: 1 }), weak, at(0.1));
    expect(first.result).toBe("won");
    expect(first.state.brooch).toBe(true);
    expect(first.state.wards).toBe(1);
    expect(first.state.recap?.traveler).toBe(true);
    expect(first.state.recap?.lines.join(" ")).toContain("brooch");
  });

  it("lets the loss through when its chance doesn't come up", () => {
    const outcome = playFight(brooched({ wards: 1 }), weak, at(0.9));
    expect(outcome.result).toBe("warded");
    expect(outcome.state.brooch).toBe(true);
  });

  it("waits behind an ally from the event, which is spent first", () => {
    const outcome = playFight(brooched({ allies: 1 }), weak, at(0.1));
    expect(outcome.result).toBe("won");
    expect(outcome.state.allies).toBe(0);
    expect(outcome.state.brooch).toBe(true);
  });
});

describe("the ally", () => {
  const helper = card("h", "wit", [3, 9, 3]);
  const at = (roll: number) => ({ pool: POOL, hand: [weak, helper], random: () => roll });

  it("steps in on a loss when its chance comes up, and is spent", () => {
    const outcome = playFight(run("normal", { allies: 1, wards: 1 }), weak, at(0.1));
    expect(outcome.result).toBe("won");
    expect(outcome.state.allies).toBe(0);
    expect(outcome.state.wards).toBe(1);
    expect(outcome.state.geld).toBe(10);
    expect(outcome.state.recap?.lines.join(" ")).toContain("traveler you rescued");
    expect(outcome.state.recap?.traveler).toBe(true);
  });

  it("is kept when its chance doesn't come up, and the ward breaks as before", () => {
    const outcome = playFight(run("normal", { allies: 1, wards: 1 }), weak, at(0.9));
    expect(outcome.result).toBe("warded");
    expect(outcome.state.allies).toBe(1);
    expect(outcome.state.wards).toBe(0);
  });

  it("does nothing on a win", () => {
    const outcome = playFight(run("normal", { allies: 1 }), strong, at(0.1));
    expect(outcome.result).toBe("won");
    expect(outcome.state.allies).toBe(1);
    expect(outcome.state.recap?.traveler).toBeUndefined();
  });

  it("is given by an event", () => {
    const state = run();
    applyEffect(state, { kind: "ally" });
    expect(state.allies).toBe(1);
  });
});

describe("tonics", () => {
  const power2 = { stat: "power", size: 2 } as const;
  const wit1 = { stat: "wit", size: 1 } as const;
  const held = (extra: Partial<DungeonState> = {}) =>
    run("normal", { tonics: [power2, power2, wit1], wards: 1, ...extra });

  it("are bought off the shelf and carried", () => {
    const state = run();
    applyEffect(state, { kind: "tonic", tonic: power2 });
    expect(state.tonics).toEqual([power2]);
  });

  it("are counted by kind, strongest first", () => {
    expect(tonicStock(held())).toEqual([
      { tonic: power2, count: 2 },
      { tonic: wit1, count: 1 },
    ]);
  });

  it("raise the readied stat for the next card played, and are spent on it", () => {
    const card4 = card("p", "power", [4, 1, 1]);
    const primed = primeTonic(held(), power2);
    expect(primed.primed).toEqual(power2);
    expect(previewRound(primed, card4).challenger.attackStat).toBe(6);

    const outcome = playFight(primed, card4, source);
    expect(outcome.round.challenger.attackStat).toBe(6);
    expect(outcome.state.tonics).toEqual([power2, wit1]);
    expect(outcome.state.primed).toBeUndefined();
    expect(outcome.state.tonicRoom).toBe(primed.depth);
    expect(outcome.state.recap?.lines.join(" ")).toContain("+2 Power Tonic");
  });

  it("allow one a fight, through a stalemate too", () => {
    const outcome = playFight(
      primeTonic(held({ secondWinds: 1 }), power2),
      weak,
      source,
    );
    expect(outcome.result).toBe("stalemate");
    expect(() => primeTonic(outcome.state, wit1)).toThrow("one a fight");
  });

  it("can be put back before a card is played", () => {
    const back = primeTonic(primeTonic(held(), power2), null);
    expect(back.primed).toBeUndefined();
    expect(back.tonics).toHaveLength(3);
    expect(playFight(back, weak, source).state.tonics).toHaveLength(3);
  });

  it("are refused outside a fight, or when none is held", () => {
    expect(() => primeTonic(held(), { stat: "heart", size: 3 })).toThrow(
      "don't have",
    );
    expect(() =>
      primeTonic({ ...held(), phase: "doors" }, power2),
    ).toThrow("fight");
  });

  it("read back from the item dropdown, beside a coffee's wake", () => {
    expect(parseUseChoice("t:wit:3")).toEqual({
      kind: "tonic",
      tonic: { stat: "wit", size: 3 },
    });
    expect(parseUseChoice("t:none")).toEqual({ kind: "tonic", tonic: null });
    expect(parseUseChoice("w4")).toEqual({ kind: "wake", handIndex: 4 });
    expect(parseUseChoice("t:wit:4")).toBeNull();
    expect(parseUseChoice("t:luck:1")).toBeNull();
    expect(parseUseChoice("w")).toBeNull();
  });
});
