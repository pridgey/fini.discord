import type {
  CardRarity,
  V2CardDefinitionRecord,
} from "../../types/PocketbaseTablesV2";
import {
  getCardDefinitions,
  getLegendaryHolders,
  getPopulationCounts,
  ownedDefinitionIds,
  legendaryKey,
  grantCard,
  rollCopyKeyword,
} from "./cardStore";
import {
  LEGENDARY_EFFECTS,
  LEGENDARY_ODDS,
  rollLegendaryEffect,
  rollLegendaryTier,
  type LegendaryTier,
} from "./legendary";
import { getGodPackState, godPackChance, recordPackOpen } from "./godPacks";
import type { OwnedCard } from "./types";

/**
 * v2 pack generation.
 *
 * Three rarities instead of six, and prestige moved onto the cosmetic Foil axis:
 * foil can roll on any card at any rarity, never changes a stat, and is therefore
 * infinitely printable without power creep.
 */

export type PackOdds = Record<CardRarity, number>;

/** Percentages, summing to 100. */
export const PACK_ODDS: PackOdds = {
  common: 70,
  uncommon: 25,
  full_art: 5,
  // Never in a pack: summoned from a completed set of dungeon items.
  summoned: 0,
};

/**
 * A set pack's odds: leaner on rares than a pack drawn from every set. A set
 * pack narrows the draw to one set, which made it the way to farm that set's
 * full-arts; this keeps it a way to fill out a set's commons and uncommons.
 */
export const SET_PACK_ODDS: PackOdds = {
  common: 75,
  uncommon: 22,
  full_art: 3,
  summoned: 0,
};

export const PACK_SIZE = 5;

/**
 * Most packs one `/finicard pack` can open at once. Each is rolled on its own,
 * exactly as if bought one by one - a bulk buy changes how many packs, never
 * what is in them.
 */
export const MAX_PACKS_AT_ONCE = 10;

/** Chance any single card in a pack comes back foil. */
export const FOIL_CHANCE = 0.03;

/**
 * Chance a pack holds a Secret Art. Its own roll, on top of the pack's usual
 * odds: a Secret Art takes the place of one card in the pack, and never comes
 * out of the full-art slot.
 */
export const SECRET_ART_CHANCE = 0.01;

/** What a pack drawn from every set costs, and one drawn from a single set. */
export const PACK_COST = 25;
export const SET_PACK_COST = 40;

/**
 * The sets a pack can be bought from on their own. A set listed before its
 * cards are active answers "isn't out yet" - and it only shows in Discord once
 * the commands are registered again, so that can wait for launch day.
 */
export const BOOSTER_SETS = [1, 2, 3, 4, 5] as const;

/** Order used when a rarity is exhausted and we fall back down the ladder. */
const FALLBACK_ORDER: CardRarity[] = ["full_art", "uncommon", "common"];

type Random = () => number;

/** Rolls one rarity against the odds table. Pure, so tests can pin the roll. */
export const rollRarity = (
  odds: PackOdds = PACK_ODDS,
  random: Random = Math.random,
): CardRarity => {
  const roll = random() * 100;
  let cumulative = 0;
  for (const rarity of FALLBACK_ORDER.slice().reverse()) {
    cumulative += odds[rarity];
    if (roll < cumulative) return rarity;
  }
  return "common";
};

export const rollPackRarities = (
  size: number = PACK_SIZE,
  odds: PackOdds = PACK_ODDS,
  random: Random = Math.random,
): CardRarity[] => Array.from({ length: size }, () => rollRarity(odds, random));

/**
 * A pack of all commons, under a boon that promised better: one of them turns
 * uncommon. Changes the rolls in place.
 */
export const withUncommonFloor = (
  rarities: CardRarity[],
  random: Random = Math.random,
): CardRarity[] => {
  if (rarities.length > 0 && !rarities.some((rarity) => rarity !== "common"))
    rarities[Math.floor(random() * rarities.length)] = "uncommon";
  return rarities;
};

/** Definitions of a rarity that still have room left in the server population. */
const availableOfRarity = (
  definitions: V2CardDefinitionRecord[],
  counts: Map<string, number>,
  rarity: CardRarity,
): V2CardDefinitionRecord[] =>
  definitions.filter(
    (definition) =>
      definition.rarity === rarity &&
      // Secret Arts are full-arts by rule, but only their own roll finds them.
      !definition.secret_art &&
      (definition.population <= 0 ||
        (counts.get(definition.id ?? "") ?? 0) < definition.population),
  );

/**
 * Picks a card of `rarity`, walking down the rarity ladder if that tier is
 * exhausted for the server. Returns null only when the entire pool is claimed.
 */
export const selectCard = (
  definitions: V2CardDefinitionRecord[],
  counts: Map<string, number>,
  rarity: CardRarity,
  random: Random = Math.random,
): V2CardDefinitionRecord | null => {
  const startIndex = FALLBACK_ORDER.indexOf(rarity);
  const ladder = FALLBACK_ORDER.slice(startIndex < 0 ? 0 : startIndex);

  for (const tier of ladder) {
    const pool = availableOfRarity(definitions, counts, tier);
    if (pool.length > 0) {
      return pool[Math.floor(random() * pool.length)];
    }
  }

  return null;
};

/**
 * Whether the server has a full-art copy left for each of `size` cards - a
 * card with no population limit counts as endless.
 */
export const canFillGodPack = (
  definitions: V2CardDefinitionRecord[],
  counts: Map<string, number>,
  size: number,
): boolean => {
  let copies = 0;
  for (const definition of availableOfRarity(definitions, counts, "full_art")) {
    if (definition.population <= 0) return true;
    copies += definition.population - (counts.get(definition.id ?? "") ?? 0);
    if (copies >= size) return true;
  }
  return copies >= size;
};

/** Secret Arts with room left in the server population. */
export const availableSecretArts = (
  definitions: V2CardDefinitionRecord[],
  counts: Map<string, number>,
): V2CardDefinitionRecord[] =>
  definitions.filter(
    (definition) =>
      !!definition.secret_art &&
      (definition.population <= 0 ||
        (counts.get(definition.id ?? "") ?? 0) < definition.population),
  );

/** Full-arts that can come out Legendary: every one but the Secret Arts, which are not animated. */
export const availableLegendaries = (
  definitions: V2CardDefinitionRecord[],
): V2CardDefinitionRecord[] =>
  definitions.filter(
    (definition) => definition.rarity === "full_art" && !definition.secret_art,
  );

/**
 * A Legendary of `tier`: an animation, and a card that has no Legendary with
 * that animation on the server yet - each card has one per animation there.
 * The rolled animation is tried first, then the tier's others; null when every
 * card has every animation of the tier.
 */
export const pickLegendary = (
  pool: V2CardDefinitionRecord[],
  holders: Set<string>,
  tier: LegendaryTier,
  random: Random,
): { definition: V2CardDefinitionRecord; effect: string } | null => {
  const rolled = rollLegendaryEffect(tier, random());
  const effects = [
    rolled,
    ...Object.keys(LEGENDARY_EFFECTS)
      .filter(
        (effect) => LEGENDARY_EFFECTS[effect] === tier && effect !== rolled,
      )
      .sort(),
  ];
  for (const effect of effects) {
    const open = pool.filter(
      (definition) => !holders.has(legendaryKey(definition.id ?? "", effect)),
    );
    if (open.length > 0)
      return { definition: open[Math.floor(random() * open.length)], effect };
  }
  return null;
};

/**
 * A pack boon's pick for one slot: a card of the rolled rarity that fits the
 * boon and isn't in the pack already. Null when the boon has no say in this
 * slot or nothing fits, and the slot takes the usual draw - a boon narrows
 * the draw, never past what the pool can pay.
 */
export const pickBoonedCard = ({
  definitions,
  counts,
  rarity,
  held,
  drawn,
  boon,
  random = Math.random,
}: {
  definitions: V2CardDefinitionRecord[];
  counts: Map<string, number>;
  rarity: CardRarity;
  /** Definitions the player owns. */
  held: ReadonlySet<string>;
  /** Definitions already in this pack. */
  drawn: ReadonlySet<string>;
  boon: Pick<OpenPackInput, "freshOnly" | "leanFresh" | "leanSeries">;
  random?: Random;
}): V2CardDefinitionRecord | null => {
  const pickFrom = (pool: V2CardDefinitionRecord[]) => {
    const open = availableOfRarity(pool, counts, rarity).filter(
      (definition) => !drawn.has(definition.id ?? ""),
    );
    return open.length ? open[Math.floor(random() * open.length)] : null;
  };

  if (boon.leanSeries && random() < 0.5) {
    const leaned = pickFrom(
      definitions.filter((d) => d.series === boon.leanSeries),
    );
    if (leaned) return leaned;
  }
  if (boon.freshOnly || (boon.leanFresh && random() < 0.5)) {
    return pickFrom(definitions.filter((d) => !held.has(d.id ?? "")));
  }
  return null;
};

export type OpenPackInput = {
  userId: string;
  serverId: string;
  identifier: string;
  size?: number;
  odds?: PackOdds;
  foilChance?: number;
  /** Chance this pack holds a Secret Art. Defaults to `SECRET_ART_CHANCE`. */
  secretArtChance?: number;
  /**
   * Draw only from this release set. Everything in the pack comes from it -
   * a Secret Art or a Legendary too - so a set with none of those has none
   * to give. Absent, the pack draws from every set.
   */
  set?: number;
  /** Chance this pack holds a Legendary, by tier. Defaults to `LEGENDARY_ODDS`. */
  legendaryOdds?: Record<LegendaryTier, number>;
  /**
   * Chance this pack is all full-arts. Absent, the server's own odds from
   * `godPacks.ts`, and the pack counts toward them; given, it doesn't.
   */
  godPackChance?: number;
  /** At least one card uncommon or better: a pack boon (`boons.ts`). */
  uncommonFloor?: boolean;
  /** Only cards the player doesn't own yet, where the pool has any: a pack boon. */
  freshOnly?: boolean;
  /** About half the cards ones the player doesn't own yet: a pack boon. */
  leanFresh?: boolean;
  /** About half the cards from this series, where it has any: a pack boon. */
  leanSeries?: string;
  random?: Random;
};

export type OpenPackResult = {
  pulls: OwnedCard[];
  /** Cards the pack wanted to hand out but could not, because the pool is dry. */
  shortfall: number;
  /** Whether this was a god pack: every card full-art. */
  godPack: boolean;
};

/** Rolls a pack and writes the pulls to the user's v2 collection. */
export const openPack = async (
  input: OpenPackInput,
): Promise<OpenPackResult> => {
  const random = input.random ?? Math.random;
  const size = input.size ?? PACK_SIZE;
  const foilChance = input.foilChance ?? FOIL_CHANCE;

  const everything = await getCardDefinitions();
  const definitions = input.set
    ? everything.filter((definition) => definition.set === input.set)
    : everything;
  if (definitions.length === 0) {
    return { pulls: [], shortfall: size, godPack: false };
  }

  const counts = await getPopulationCounts(input.serverId);
  // What the player held before this pack, so its pulls can say they're new.
  const held = await ownedDefinitionIds(input.userId, input.serverId);
  // A god pack replaces the rarity rolls, not the Secret Art or Legendary
  // ones below - those can still take a slot, which only makes it better.
  const countsTowardGodPacks = input.godPackChance === undefined;
  const godPackOdds = countsTowardGodPacks
    ? await getGodPackState(input.serverId)
        .then((state) => godPackChance(state, new Date()))
        // Odds that can't be read are none - the pack opens regardless.
        .catch((error) => {
          console.error("Error reading god pack odds:", error);
          return 0;
        })
    : (input.godPackChance ?? 0);
  const godPack =
    size > 0 &&
    random() < godPackOdds &&
    canFillGodPack(definitions, counts, size);
  const rarities: CardRarity[] = godPack
    ? Array.from({ length: size }, () => "full_art")
    : rollPackRarities(
        size,
        input.odds ?? (input.set ? SET_PACK_ODDS : PACK_ODDS),
        random,
      );
  if (input.uncommonFloor) withUncommonFloor(rarities, random);

  const pulls: OwnedCard[] = [];
  let shortfall = 0;

  // Rolled only while there is a Secret Art to find, so a pool without any
  // opens exactly as it did before they existed.
  const secretArts = availableSecretArts(definitions, counts);
  const secretSlot =
    secretArts.length > 0 &&
    random() < (input.secretArtChance ?? SECRET_ART_CHANCE)
      ? Math.floor(random() * rarities.length)
      : -1;

  // The same again for a Legendary: its own roll, taking the place of one
  // card - and never the Secret Art's place, should a pack hold both.
  const legendaries = availableLegendaries(definitions);
  const legendaryHolders =
    legendaries.length > 0
      ? await getLegendaryHolders(input.serverId)
      : new Set<string>();
  const legendaryTier =
    legendaries.length > 0
      ? rollLegendaryTier(random(), input.legendaryOdds ?? LEGENDARY_ODDS)
      : null;
  let legendarySlot = legendaryTier
    ? Math.floor(random() * rarities.length)
    : -1;
  if (legendarySlot >= 0 && legendarySlot === secretSlot) {
    legendarySlot = (legendarySlot + 1) % rarities.length;
  }

  const drawn = new Set<string>();

  for (const [slot, rarity] of rarities.entries()) {
    const pickedLegendary =
      slot === legendarySlot && legendaryTier
        ? pickLegendary(legendaries, legendaryHolders, legendaryTier, random)
        : null;
    const legendary = pickedLegendary?.effect ?? "";
    const definition = pickedLegendary
      ? pickedLegendary.definition
      : slot === secretSlot
        ? secretArts[Math.floor(random() * secretArts.length)]
        : (pickBoonedCard({
              definitions,
              counts,
              rarity,
              held,
              drawn,
              boon: input,
              random,
            }) ?? selectCard(definitions, counts, rarity, random));

    if (!definition) {
      shortfall += 1;
      continue;
    }

    const definitionId = definition.id ?? "";
    drawn.add(definitionId);
    // A Legendary takes none of its card's ordinary copies.
    if (!legendary)
      counts.set(definitionId, (counts.get(definitionId) ?? 0) + 1);

    const foil = random() < foilChance;
    const record = await grantCard({
      userId: input.userId,
      serverId: input.serverId,
      identifier: input.identifier,
      definitionId,
      foil,
      // Rolled here, per pull: the same card comes out of different packs
      // with different keywords.
      keyword: rollCopyKeyword(definition.rarity, random),
      legendary,
      // Kept on the card, so it can say where it came from long after the
      // pull - in a bulk pull above all, where a god pack's cards are mixed
      // in with the rest.
      acquiredFrom: godPack ? "god_pack" : "pack",
    });

    // The first copy of a card is new; a second of it in the same pack isn't.
    const isNew = !held.has(definitionId);
    held.add(definitionId);
    pulls.push({ ...record, definition, isNew, fromGodPack: godPack });
  }

  if (countsTowardGodPacks) {
    // The cards are already given; a lost note only nudges the odds.
    await recordPackOpen({
      serverId: input.serverId,
      userId: input.userId,
      godPack,
    }).catch((error) => console.error("Error noting a pack opened:", error));
  }

  return { pulls, shortfall, godPack };
};
