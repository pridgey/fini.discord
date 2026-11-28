import { createHash } from "crypto";
import type { V2DeckRecord } from "../../types/PocketbaseTablesV2";
import { findKeyword, KEYWORD_GRADES } from "./keywords";
import { buybackPrice } from "./market";
import type { OwnedCard } from "./types";

/**
 * What may be sold, and what is worth a second thought first.
 *
 * Every way of selling a card asks this module. A bulk sale never sells a
 * protected copy: it holds it back and says why, and the player can still sell
 * it on its own. A single sale was picked by hand, so it only warns.
 *
 * A copy is protected when it is:
 *   - a favorite;
 *   - in one of the owner's decks;
 *   - Full Art or rarer (Summoned, Secret Art, Legendary);
 *   - a foil;
 *   - in a dungeon run or battle that isn't over;
 *   - the owner's last copy of that card. A bulk sale that would sell every
 *     copy of a card keeps the best one, unless the player asks, in a second
 *     confirmation, to sell those too. The others have no such override.
 *
 * Pure: whoever calls it reads the collection, decks and hands in play.
 */

export type SellBlocker =
  | "favorite"
  | "in_deck"
  | "rare"
  | "foil"
  | "in_play";

/** In the order a player would care about them. */
export const SELL_BLOCKERS: SellBlocker[] = [
  "in_play",
  "favorite",
  "in_deck",
  "rare",
  "foil",
];

/** For a count of held-back cards: "3 favorites". */
export const BLOCKER_PLURAL: Record<SellBlocker, [string, string]> = {
  favorite: ["favorite", "favorites"],
  in_deck: ["in a deck", "in decks"],
  rare: ["Full Art or rarer", "Full Art or rarer"],
  foil: ["foil", "foils"],
  in_play: ["in a fight that isn't over", "in fights that aren't over"],
};

/** Everything a sale is checked against, read once for the whole sale. */
export type SaleContext = {
  /** Every copy the seller holds on the server. */
  collection: OwnedCard[];
  decks: Pick<V2DeckRecord, "name" | "cards">[];
  /** Copies dealt into a dungeon run or a battle that isn't over. */
  inPlay: Set<string>;
};

/** True for anything at or above Full Art. */
export const isRare = (copy: OwnedCard): boolean =>
  !!copy.legendary ||
  !!copy.definition.secret_art ||
  (copy.definition.rarity !== "common" &&
    copy.definition.rarity !== "uncommon");

/** The names of the decks a copy is in. */
export const decksHolding = (
  copyId: string,
  decks: SaleContext["decks"],
): string[] =>
  decks.filter((deck) => (deck.cards ?? []).includes(copyId)).map((deck) => deck.name);

/** Why a copy is protected, leaving out whether it's the last of its card. */
export const copyBlockers = (
  copy: OwnedCard,
  context: Pick<SaleContext, "decks" | "inPlay">,
): SellBlocker[] => {
  const id = copy.id ?? "";
  const found = new Set<SellBlocker>();
  if (context.inPlay.has(id)) found.add("in_play");
  if (copy.favorite) found.add("favorite");
  if (decksHolding(id, context.decks).length > 0) found.add("in_deck");
  if (isRare(copy)) found.add("rare");
  if (copy.foil) found.add("foil");
  return SELL_BLOCKERS.filter((blocker) => found.has(blocker));
};

const gradeRank = (copy: OwnedCard): number => {
  const keyword = findKeyword(copy.keyword ?? "");
  return keyword ? KEYWORD_GRADES.indexOf(keyword.grade) + 1 : 0;
};

/**
 * Of several copies of one card, the one to keep: the best ability, then the
 * lowest number, then the first one owned.
 */
export const bestCopy = (copies: OwnedCard[]): OwnedCard =>
  [...copies].sort(
    (a, b) =>
      gradeRank(b) - gradeRank(a) ||
      (a.serial || Infinity) - (b.serial || Infinity) ||
      (a.created ?? "").localeCompare(b.created ?? "") ||
      (a.id ?? "").localeCompare(b.id ?? ""),
  )[0];

export type HeldCopy = { copy: OwnedCard; reasons: SellBlocker[] };

export type SalePlan = {
  /** What Fini buys if this plan is confirmed. */
  sell: OwnedCard[];
  /** Protected copies, kept whatever the player says: favorites, decks, rarity, foils, fights. */
  held: HeldCopy[];
  /**
   * The best copy of each card the sale would otherwise take every copy of.
   * Kept unless the plan was made with `includeLastCopies`, when they are in
   * `sell` too.
   */
  lastCopies: OwnedCard[];
  /** What Fini pays for everything in `sell`. */
  total: number;
  /** What Fini pays for `lastCopies`. */
  lastCopiesTotal: number;
  /** Identifies exactly what `sell` holds, so a confirmation can't sell something else. */
  fingerprint: string;
};

/**
 * Splits the copies a player picked into what Fini buys and what's kept.
 *
 * @param picked The copies the player asked to sell. Anything not theirs, or
 *   listed twice, is ignored.
 * @param includeLastCopies Sell the last copy of a card too, when the player
 *   has asked for that in so many words.
 */
export const planBulkSale = (
  picked: OwnedCard[],
  context: SaleContext,
  { includeLastCopies = false }: { includeLastCopies?: boolean } = {},
): SalePlan => {
  const owned = new Map(context.collection.map((copy) => [copy.id ?? "", copy]));
  const chosen = [
    ...new Map(
      picked
        .filter((copy) => owned.has(copy.id ?? ""))
        .map((copy) => [copy.id ?? "", owned.get(copy.id ?? "")!]),
    ).values(),
  ];

  const held: HeldCopy[] = [];
  const sellable: OwnedCard[] = [];
  for (const copy of chosen) {
    const reasons = copyBlockers(copy, context);
    if (reasons.length > 0) held.push({ copy, reasons });
    else sellable.push(copy);
  }

  // Where the sale would take every copy of a card, the best one is set apart.
  const sellingIds = new Set(sellable.map((copy) => copy.id ?? ""));
  const lastCopies: OwnedCard[] = [];
  const byCard = Map.groupBy(sellable, (copy) => copy.definition.id ?? "");
  for (const [definitionId, copies] of byCard) {
    const left = context.collection.some(
      (copy) =>
        copy.definition.id === definitionId && !sellingIds.has(copy.id ?? ""),
    );
    if (!left) lastCopies.push(bestCopy(copies));
  }

  const lastIds = new Set(lastCopies.map((copy) => copy.id ?? ""));
  const sell = includeLastCopies
    ? sellable
    : sellable.filter((copy) => !lastIds.has(copy.id ?? ""));
  return {
    sell,
    held,
    lastCopies,
    total: totalOf(sell),
    lastCopiesTotal: totalOf(lastCopies),
    fingerprint: fingerprintOf(sell),
  };
};

const totalOf = (copies: OwnedCard[]): number =>
  copies.reduce((sum, copy) => sum + priceOf(copy), 0);

/** What Fini pays for one copy. */
export const priceOf = (copy: OwnedCard): number =>
  buybackPrice({
    rarity: copy.definition.rarity,
    secretArt: !!copy.definition.secret_art,
    legendary: copy.legendary ?? "",
    foil: !!copy.foil,
  });

/** Short and order-free: the same copies always give the same print. */
export const fingerprintOf = (copies: OwnedCard[]): string =>
  createHash("sha1")
    .update(
      copies
        .map((copy) => copy.id ?? "")
        .sort()
        .join(","),
    )
    .digest("hex")
    .slice(0, 10);

/**
 * Why a player might not mean to sell this one copy, as sentences. Empty when
 * there's nothing to say. A single sale goes ahead after these are shown.
 */
export const singleSaleWarnings = (
  copy: OwnedCard,
  context: SaleContext,
): string[] => {
  const id = copy.id ?? "";
  const warnings: string[] = [];
  for (const blocker of copyBlockers(copy, context)) {
    if (blocker === "in_play")
      warnings.push("It's in a dungeon run or battle that isn't over.");
    if (blocker === "favorite") warnings.push("It's one of your favorites.");
    if (blocker === "in_deck") {
      const names = decksHolding(id, context.decks);
      warnings.push(
        `It's in your deck${names.length === 1 ? "" : "s"} ${names.map((name) => `**${name}**`).join(", ")}, which will be a card short.`,
      );
    }
    if (blocker === "rare") warnings.push("It's Full Art or rarer.");
    if (blocker === "foil") warnings.push("It's a foil.");
  }
  const others = context.collection.filter(
    (other) => other.definition.id === copy.definition.id && other.id !== id,
  );
  if (others.length === 0) warnings.push("It's your only copy of this card.");
  return warnings;
};

/** "4 favorites, 2 in decks", counting each copy once, by its first reason. */
export const heldSummary = (held: HeldCopy[]): string => {
  const counts = new Map<SellBlocker, number>();
  for (const { reasons } of held) {
    const first = SELL_BLOCKERS.find((blocker) => reasons.includes(blocker));
    if (first) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return SELL_BLOCKERS.filter((blocker) => counts.has(blocker))
    .map((blocker) => {
      const count = counts.get(blocker)!;
      return `${count} ${BLOCKER_PLURAL[blocker][count === 1 ? 0 : 1]}`;
    })
    .join(", ");
};
