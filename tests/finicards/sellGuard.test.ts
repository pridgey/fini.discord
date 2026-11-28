import { describe, expect, test } from "bun:test";
import {
  bestCopy,
  copyBlockers,
  heldSummary,
  planBulkSale,
  singleSaleWarnings,
  type SaleContext,
} from "../../modules/finicards/sellGuard";
import type { OwnedCard } from "../../modules/finicards/types";

let next = 0;
const copy = (
  definitionId: string,
  overrides: Partial<OwnedCard> = {},
  definition: Partial<OwnedCard["definition"]> = {},
): OwnedCard => {
  next += 1;
  return {
    id: `copy${next}`,
    user_id: "u",
    server_id: "s",
    identifier: "u-s",
    card: definitionId,
    foil: false,
    acquired_from: "pack",
    created: `2026-11-${String(next % 28 || 1).padStart(2, "0")} 00:00:00`,
    ...overrides,
    definition: {
      id: definitionId,
      card_name: `Card ${definitionId}`,
      series: "Test",
      rarity: "common",
      power: 7,
      wit: 4,
      heart: 4,
      card_type: "power",
      tags: [],
      keyword: "",
      cost: 2,
      set_piece: "",
      art_url: "",
      legacy_card: "",
      population: 0,
      active: true,
      ...definition,
    },
  } as OwnedCard;
};

const context = (
  collection: OwnedCard[],
  extra: Partial<SaleContext> = {},
): SaleContext => ({ collection, decks: [], inPlay: new Set(), ...extra });

const ids = (cards: OwnedCard[]) => cards.map((card) => card.id).sort();

describe("what protects a copy", () => {
  test("each rule holds a copy back for its own reason", () => {
    const favorite = copy("a", { favorite: true });
    const decked = copy("b");
    const fullArt = copy("c", {}, { rarity: "full_art" });
    const summoned = copy("d", {}, { rarity: "summoned" as never });
    const secret = copy("e", {}, { rarity: "full_art", secret_art: true });
    const legendary = copy("f", { legendary: "cosmos" });
    const foil = copy("g", { foil: true });
    const fighting = copy("h");
    const plain = copy("i");
    const all = [favorite, decked, fullArt, summoned, secret, legendary, foil, fighting, plain];
    const ctx = context(all, {
      decks: [{ name: "Main", cards: [decked.id!] }],
      inPlay: new Set([fighting.id!]),
    });

    expect(copyBlockers(favorite, ctx)).toEqual(["favorite"]);
    expect(copyBlockers(decked, ctx)).toEqual(["in_deck"]);
    for (const rare of [fullArt, summoned, secret, legendary])
      expect(copyBlockers(rare, ctx)).toEqual(["rare"]);
    expect(copyBlockers(foil, ctx)).toEqual(["foil"]);
    expect(copyBlockers(fighting, ctx)).toEqual(["in_play"]);
    expect(copyBlockers(plain, ctx)).toEqual([]);
  });
});

describe("a bulk sale", () => {
  test("sells unprotected spares and keeps one of each card", () => {
    const [a1, a2, a3] = [copy("a"), copy("a"), copy("a")];
    const single = copy("b");
    const plan = planBulkSale([a1, a2, a3, single], context([a1, a2, a3, single]));

    expect(plan.sell).toHaveLength(2);
    expect(plan.total).toBe(4);
    expect(plan.held).toEqual([]);
    expect(plan.lastCopies).toHaveLength(2);
    expect(ids(plan.lastCopies)).toContain(single.id);
    expect(plan.lastCopiesTotal).toBe(4);
  });

  test("sells the last copies too only when asked", () => {
    const [a1, a2] = [copy("a"), copy("a")];
    const single = copy("b");
    const favorite = copy("c", { favorite: true });
    const all = context([a1, a2, single, favorite]);
    const kept = planBulkSale([a1, a2, single, favorite], all);
    const everything = planBulkSale([a1, a2, single, favorite], all, {
      includeLastCopies: true,
    });

    expect(ids(everything.sell)).toEqual(ids([a1, a2, single]));
    expect(everything.total).toBe(6);
    expect(ids(everything.lastCopies)).toEqual(ids(kept.lastCopies));
    // The override reaches last copies only: a favorite stays.
    expect(everything.held.map((held) => held.copy.id)).toEqual([favorite.id]);
    // A different sale, so the two confirms can't stand in for each other.
    expect(everything.fingerprint).not.toBe(kept.fingerprint);
  });

  test("a protected copy left behind counts as the one kept", () => {
    const foil = copy("a", { foil: true });
    const [a1, a2] = [copy("a"), copy("a")];
    const plan = planBulkSale([foil, a1, a2], context([foil, a1, a2]));
    expect(ids(plan.sell)).toEqual(ids([a1, a2]));
    expect(plan.held).toEqual([{ copy: foil, reasons: ["foil"] }]);
  });

  test("a copy outside the picked cards also counts as kept", () => {
    const [a1, a2] = [copy("a"), copy("a")];
    const plan = planBulkSale([a1], context([a1, a2]));
    expect(ids(plan.sell)).toEqual([a1.id]);
    expect(plan.held).toEqual([]);
  });

  test("keeps the copy with the best ability, then the lowest number", () => {
    const plain = copy("a", { serial: 1 });
    const mythic = copy("a", { keyword: "adapt", serial: 9 });
    const standard = copy("a", { keyword: "vanguard", serial: 2 });
    expect(bestCopy([plain, mythic, standard]).id).toBe(mythic.id);
    expect(bestCopy([copy("b", { serial: 5 }), copy("b", { serial: 2 })]).serial).toBe(2);

    const plan = planBulkSale([plain, mythic, standard], context([plain, mythic, standard]));
    expect(plan.lastCopies.map((copy) => copy.id)).toEqual([mythic.id]);
  });

  test("ignores cards that aren't the seller's, and repeats", () => {
    const mine = copy("a");
    const spare = copy("a");
    const theirs = copy("z", { user_id: "someone else" });
    const plan = planBulkSale([mine, mine, theirs], context([mine, spare]));
    expect(ids(plan.sell)).toEqual([mine.id]);
  });

  test("pays the foil bonus and the rarity's price", () => {
    const uncommon = copy("a", {}, { rarity: "uncommon" });
    const spare = copy("a", {}, { rarity: "uncommon" });
    expect(planBulkSale([uncommon], context([uncommon, spare])).total).toBe(5);
  });

  test("its fingerprint names exactly what sells, in any order", () => {
    // The first is the one kept, by its number.
    const [a1, a2, a3] = [copy("a", { serial: 1 }), copy("a"), copy("a")];
    const all = context([a1, a2, a3]);
    const plan = planBulkSale([a1, a2, a3], all);
    expect(ids(plan.sell)).toEqual(ids([a2, a3]));
    expect(planBulkSale([a3, a2, a1], all).fingerprint).toBe(plan.fingerprint);

    // One that was going to sell is favorited in the meantime: a different sale.
    const changed = context([a1, { ...a2, favorite: true }, a3]);
    expect(planBulkSale([a1, a2, a3], changed).fingerprint).not.toBe(
      plan.fingerprint,
    );
  });

  test("says what was kept, a copy counted once", () => {
    const favoriteFoil = copy("a", { favorite: true, foil: true });
    const foil = copy("b", { foil: true });
    const last = copy("c");
    const plan = planBulkSale(
      [favoriteFoil, foil, last],
      context([favoriteFoil, foil, last]),
    );
    expect(heldSummary(plan.held)).toBe("1 favorite, 1 foil");
    expect(plan.lastCopies).toEqual([last]);
  });
});

describe("a single sale", () => {
  test("warns about everything, and the last copy", () => {
    const card = copy("a", { favorite: true, foil: true });
    const warnings = singleSaleWarnings(
      card,
      context([card], { decks: [{ name: "Main", cards: [card.id!] }] }),
    );
    expect(warnings).toEqual([
      "It's one of your favorites.",
      "It's in your deck **Main**, which will be a card short.",
      "It's a foil.",
      "It's your only copy of this card.",
    ]);
  });

  test("has nothing to say about a spare common", () => {
    const [a1, a2] = [copy("a"), copy("a")];
    expect(singleSaleWarnings(a1, context([a1, a2]))).toEqual([]);
  });
});
