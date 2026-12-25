import type {
  ArtAdjust,
  CardRarity,
  CardType,
  V2CardDefinitionRecord,
  V2UserCardRecord,
} from "../../types/PocketbaseTablesV2";
import type { BattleRules } from "./rules";

/** A card as the battle engine sees it. Flat, serialisable, no Pocketbase. */
export type BattleCard = {
  /** The `v2_user_card` id, or a synthetic id for simulations. */
  instanceId: string;
  definitionId: string;
  /** What the copy is called: its nickname if it has one, else the card's name. */
  name: string;
  /**
   * The card's own name, when a nickname is shown in its place. Anything that
   * means the card rather than the copy - which Summoned card it is - reads
   * this.
   */
  cardName?: string;
  series: string;
  rarity: CardRarity;
  type: CardType;
  stats: Record<CardType, number>;
  keyword: string;
  foil: boolean;
  tags: string[];
  cost: number;
  /** Artwork URL, if the card has one. Optional so test fixtures stay terse. */
  artUrl?: string;
  /** id of the v1 row this was converted from - its image is the art fallback. */
  legacyCard?: string;
  /** Flavour text, shown on templates that have room for it. */
  flavour?: string;
  /** Artist credit for the footer. */
  artist?: string;
  /** The Legendary effect this copy carries, or "" / absent for none. */
  legendary?: string;
  /** A Secret Art: a full-art with its own unique artwork, printed `SA`. */
  secretArt?: boolean;
  /** An alt art: a second card of its character and rarity, printed with an `A` after its code (`FAA`). */
  altArt?: boolean;
  /** Display only: a pack's pull that is the first copy of its card in the collection. */
  isNew?: boolean;
  /** Display only: a pull that came out of a god pack. */
  fromGodPack?: boolean;
  /** Most copies of this card a server can hold. 0 or absent = no limit. */
  population?: number;
  /** This copy's number among its card's copies on its server, from 1. */
  serial?: number;
  /** Release set number, for the footer. Absent or 0 when the card has none. */
  set?: number;
  /** Place in the release set and the set's size, printed as "12/217". */
  number?: number;
  setSize?: number;
  /** Crop corrections for the artwork. */
  artAdjust?: ArtAdjust | null;
};

export type Side = "challenger" | "defender";

/** A full accounting of one card's attack in one round. Everything shown to the
 * player is read off this, so nothing needs recomputing at render time. */
export type SideCombat = {
  card: BattleCard;
  /** Printed type. */
  printedType: CardType;
  /** The printed type stat before bonuses. */
  baseAttackStat: number;
  /** The type stat after keyword bonuses. */
  attackStat: number;
  multiplier: number;
  /** floor(attackStat * multiplier) - the doc floors the product. */
  attackValue: number;
  /** The opponent's stat matching this attack, after their defensive keywords. */
  defenseFaced: number;
  /**
   * How `defenseFaced` was reached: the opponent's stat it hit (the matching
   * one, or the lowest after `Feint`), its printed value, what their keywords
   * added to it, and what this card's `Pierce` took off. Absent on results
   * stored before it was tracked.
   */
  defense?: { stat: CardType; base: number; bonus: number; pierce: number };
  damage: number;
  /** Human-readable list of what modified this attack. */
  bonuses: string[];
  /**
   * Slug of the keyword this card fought the round with, "" for none. Differs
   * from the card's printed one after `Mimic` or `Silence`. Absent on results
   * stored before it was tracked.
   */
  activeKeyword?: string;
};

export type RoundOutcome = Side | "draw";

export type RoundResult = {
  /** 1-based. */
  slot: number;
  challenger: SideCombat;
  defender: SideCombat;
  winner: RoundOutcome;
  /** Keyword triggers and outcome overrides worth surfacing. */
  notes: string[];
};

export type MatchResult = {
  rounds: RoundResult[];
  roundsWon: Record<Side, number>;
  /** Per-round damage floored at 0, plus any `Overwhelm` doubling. */
  tiebreakDamage: Record<Side, number>;
  winner: RoundOutcome;
  decidedBy: "rounds" | "damage" | "rule";
  rules: BattleRules;
};

/** A stat spread, before it is known to be legal. */
export type StatSpread = Record<CardType, number>;

/** Result of checking a spread against the rarity budget. */
export type SpreadValidation = {
  valid: boolean;
  issues: string[];
};

export type CardDefinitionWithCount = V2CardDefinitionRecord & {
  /** Copies of this definition already claimed on the server. */
  claimed: number;
};

export type OwnedCard = V2UserCardRecord & {
  definition: V2CardDefinitionRecord;
  /** Set on a pack's pulls: the first copy of this card in the player's collection on the server. */
  isNew?: boolean;
  /** Set on a pack's pulls: the pack was a god pack. */
  fromGodPack?: boolean;
};
