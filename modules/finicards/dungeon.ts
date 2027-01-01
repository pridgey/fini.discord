import type {
  CardRarity,
  CardType,
  V2CardDefinitionRecord,
} from "../../types/PocketbaseTablesV2";
import { recordRound, resolveRound } from "./battleEngine";
import { toBattleCard } from "./cardStore";
import {
  KEYWORDS,
  createSideState,
  rollKeyword,
  type SideState,
} from "./keywords";
import { CARD_EMOJI, RULES, TYPE_PRIORITY, type BattleRules } from "./rules";
import type { BattleCard, RoundResult, Side } from "./types";
import { KIND_LABEL, itemByKey, rollItem, type ItemTier } from "./items";

/**
 * Dungeons: one player, one room at a time, for as long as they can keep going.
 *
 * A run deals a hand from a deck and drops the player into room 1. Only the
 * current room is ever visible. Once it is dealt with, two doors appear with a
 * hint of what is behind each - "a Wit room", "a shop", "an event" - and the
 * player picks one. There is no last room: enemies grow with depth until the
 * hand cannot answer them, and the question is when to walk out.
 *
 *   - **Fights** are one clash on the battle engine. Winning pays geld.
 *   - **Shops** sell buffs for geld. They last for the run and no longer.
 *   - **Events** ask for a card and roll its stat against a target. Passing
 *     pays a boon; failing costs the choice of door, never the run.
 *
 * A card that is played - into a fight or an event - is on cooldown for the
 * next `cooldownRooms` rooms. Every kind of room counts, so a shop or an event
 * is also a breather.
 *
 * There is still no second combat system: a fight is `resolveRound`, with the
 * player as the challenger and the dungeon as the defender. A run has no fixed
 * length, so keywords see it as a string of three-fight matches ("legs") - slot
 * 1, 2, 3, then slot 1 again with fresh keyword state. That keeps every keyword
 * worth what it is worth in a battle: `Momentum` tops out at +2, `Vanguard`
 * fires every third fight, `Last Stand` likewise.
 *
 * Pure: no Pocketbase, no Discord, no clock. Randomness is passed in.
 */

export type DungeonConfig = {
  /** Cards dealt for the run. */
  handSize: number;
  /** Finicoin paid to the Reserve to enter. Never refunded. */
  entryFee: number;
  /** Rooms a played card sits out. 2 = back in the third room after its own. */
  cooldownRooms: number;
  /** Fights per keyword "match". */
  legLength: number;
  /** Finicoin per geld when a run ends. The dial a difficulty setting moves. */
  coinPerGeld: number;
  /** Share of the geld kept by a run that ends in a lost fight. */
  fallenKeep: number;
  /** Every Nth room is a boss, behind both doors. */
  bossEvery: number;
  /** First depth an elite can stand behind a door. */
  eliteFrom: number;
  /**
   * The gentle opening. For the first `rooms` rooms enemies are drawn from
   * commons (the boss from uncommons) and fight `points` stat points down, so a
   * new hand gets a few rooms of geld and a first boss it can beat.
   */
  warmup: { rooms: number; points: number };
  /** Geld for winning a fight: `(base + depth * perDepth) * tier multiplier`. */
  geld: { base: number; perDepth: number; elite: number; boss: number };
  /** Stat points an enemy gets on top of its printed spread. */
  enemyPoints: { perDepth: number; elite: number; boss: number };
  /**
   * The deep: past room `from` every enemy gets `perDepth` more points a room,
   * on top of `enemyPoints.perDepth`. Without it a strong hand's buffs outgrow
   * the enemies, and a few endless runs take most of what the Reserve pays.
   */
  deep: { from: number; perDepth: number };
  /** What the second door can be, as weights. The first is always a fight. */
  doorOdds: { fight: number; elite: number; shop: number; event: number };
  /** An event passes on `stat + d(die) >= baseTarget + depth / depthPerPoint`. */
  event: { baseTarget: number; depthPerPoint: number; die: number };
  /** Items on a shop's shelf. */
  shopOffers: number;
  /**
   * Door choices that can go by without a shop on offer before one is forced.
   * Keeps a run of bad rolls from leaving geld with nowhere to go.
   */
  shopPity: number;
  /** Ward charms a run starts with. Each one forgives a lost fight. */
  startingWards: number;
  /**
   * Percent chance that the Nth boss beaten drops a full-art rather than an
   * uncommon. The last entry holds for every boss after it. Deliberately not a
   * straight line: uncommons for a long while, then the odds climb fast.
   */
  bossFullArtOdds: number[];
  /**
   * About one door choice in this many puts a card from the next unreleased
   * set behind the plain fight door, as a "Sudden" enemy, and the door says
   * so. 0 turns it off.
   */
  previewEvery: number;
  /** Chance, 0-1, that a shop also sells one hand-redraw ware. */
  specialChance: number;
  /**
   * How much shop prices rise per room, as a share of the listed price: at
   * 0.1 a ware costs twice its listed price by room 11. Geld from fights grows
   * with depth, and fixed prices let a deep run clear every shelf. Shops in the
   * warm-up sell at list price: before the first boss they are paid for out of
   * a few small fights, and the boss's purse is what covers the jump after.
   */
  shopInflation: number;
  /**
   * Chance, 0-1, that an enemy rolled from the full-art tier is a Secret Art.
   * They are a third of that tier, and without this a third of bosses were.
   */
  secretArtEnemyChance: number;
  /**
   * Dungeon items (issue #8, `items.ts`). None before room `from`; from there
   * the chance of each source climbs to its full value at room `full`. A boss
   * may drop one beside its card, an event may offer one as its reward, and a
   * shop may stock one at `price` by tier, inflated like any ware.
   */
  items: {
    from: number;
    full: number;
    boss: number;
    event: number;
    shop: number;
    price: Record<ItemTier, number>;
  };
  /**
   * The premium corner of the shelf: bigger stat wares at a bigger price, for
   * runs that got deep. None before room `from`; from there the chance a shop
   * stocks one climbs to `chance` at room `full`. Deep events likewise only
   * turn up from `eventsFrom`.
   */
  premium: { from: number; full: number; chance: number; eventsFrom: number };
  /**
   * An ally, from an early event: at each stalemate or loss after it there is
   * a `chance` that the traveler the player rescued steps in and wins the
   * fight. Spent when it fires, kept when it doesn't. Its event is only met
   * before room `until`. A Traveler's Brooch (a rare dungeon boon) brings the
   * traveler along for the whole run at `brooch`, and is never spent.
   */
  ally: { chance: number; until: number; brooch: number };
  /**
   * Tonics: `offers` on every shop's shelf, each of a random stat and a size
   * rolled by `weights`, at `price` by size (inflated like any ware). Carried
   * for the run, and one may be drunk per fight: +size to that stat on the
   * card played. Tuned with a tonic sweep of `simulate.ts`'s dungeon bot: one
   * a fight adds a few rooms; letting them stack let a hoard buy bosses.
   */
  tonics: {
    offers: number;
    price: Record<TonicSize, number>;
    weights: Record<TonicSize, number>;
  };
};

/**
 * Tuned with `scripts/finicards/simulate.ts --dungeon --keywords`. The fee
 * goes to the Reserve and the payout comes back out of it; `coinPerGeld` is set
 * so a typical deck played carefully comes out ahead of its fee, and a run that
 * ends in an early fall does not.
 */
export const DUNGEON: DungeonConfig = {
  handSize: 6,
  entryFee: 15,
  cooldownRooms: 2,
  legLength: RULES.rounds,
  coinPerGeld: 0.25,
  fallenKeep: 0.5,
  bossEvery: 5,
  eliteFrom: 6,
  warmup: { rooms: 5, points: 2 },
  geld: { base: 4, perDepth: 1, elite: 1.75, boss: 3 },
  enemyPoints: { perDepth: 0.4, elite: 2, boss: 3 },
  deep: { from: 50, perDepth: 0.4 },
  doorOdds: { fight: 30, elite: 15, shop: 25, event: 30 },
  event: { baseTarget: 9, depthPerPoint: 4, die: 6 },
  shopOffers: 3,
  shopPity: 4,
  startingWards: 1,
  bossFullArtOdds: [0, 0, 0, 10, 25, 50, 80, 100],
  previewEvery: 12,
  specialChance: 0.6,
  shopInflation: 0.1,
  secretArtEnemyChance: 0.04,
  items: {
    from: 15,
    full: 35,
    boss: 0.5,
    event: 0.15,
    shop: 0.15,
    price: { 1: 15, 2: 25, 3: 40 },
  },
  premium: { from: 25, full: 45, chance: 0.3, eventsFrom: 20 },
  ally: { chance: 0.35, until: 15, brooch: 0.2 },
  tonics: {
    offers: 2,
    price: { 1: 6, 2: 10, 3: 16 },
    weights: { 1: 50, 2: 35, 3: 15 },
  },
};

/** The chance, 0-1, that a shop at `depth` stocks a premium ware. */
export const premiumChance = (
  depth: number,
  config: DungeonConfig = DUNGEON,
): number => {
  const { from, full, chance } = config.premium;
  if (depth < from) return 0;
  return chance * Math.min(1, (depth - from + 1) / (full - from + 1));
};

/**
 * How far the item drops have grown at `depth`, 0 to 1: nothing before
 * `items.from`, a sliver at it, everything by `items.full`.
 */
export const itemChance = (
  depth: number,
  config: DungeonConfig = DUNGEON,
): number => {
  const { from, full } = config.items;
  return Math.min(1, Math.max(0, (depth - from + 1) / (full - from + 1)));
};

/** The player attacks as the challenger; the dungeon answers as the defender. */
export const PLAYER_SIDE: Side = "challenger";
export const DUNGEON_SIDE: Side = "defender";

type Random = () => number;

/** A move the rules do not allow. The message is written for the player. */
export class DungeonRuleError extends Error {}

const refuse = (message: string): never => {
  throw new DungeonRuleError(message);
};

const pick = <T>(items: T[], random: Random): T =>
  items[Math.min(items.length - 1, Math.floor(random() * items.length))];

/* -------------------------------------------------------------------------- */
/* Tonics                                                                     */
/* -------------------------------------------------------------------------- */

export type TonicSize = 1 | 2 | 3;
/** A one-fight stat boost, bought and carried for the run. */
export type Tonic = { stat: CardType; size: TonicSize };

const STAT_NAME: Record<CardType, string> = {
  power: "Power",
  wit: "Wit",
  heart: "Heart",
};

/** "+2 Power Tonic". */
export const tonicName = (tonic: Tonic): string =>
  `+${tonic.size} ${STAT_NAME[tonic.stat]} Tonic`;

export const sameTonic = (a: Tonic, b: Tonic): boolean =>
  a.stat === b.stat && a.size === b.size;

/** A card with a tonic drunk: its stat raised for this fight only. */
export const withTonic = (card: BattleCard, tonic?: Tonic | null): BattleCard =>
  tonic
    ? {
        ...card,
        stats: { ...card.stats, [tonic.stat]: card.stats[tonic.stat] + tonic.size },
      }
    : card;

/**
 * The tonics held, one entry per kind with how many: strongest first, then
 * Power, Wit, Heart.
 */
export const tonicStock = (
  state: Pick<DungeonState, "tonics">,
): { tonic: Tonic; count: number }[] => {
  const stock: { tonic: Tonic; count: number }[] = [];
  for (const tonic of state.tonics ?? []) {
    const entry = stock.find((each) => sameTonic(each.tonic, tonic));
    if (entry) entry.count += 1;
    else stock.push({ tonic, count: 1 });
  }
  return stock.sort(
    (a, b) =>
      b.tonic.size - a.tonic.size ||
      TYPE_PRIORITY.indexOf(a.tonic.stat) - TYPE_PRIORITY.indexOf(b.tonic.stat),
  );
};

/* -------------------------------------------------------------------------- */
/* Buffs                                                                      */
/* -------------------------------------------------------------------------- */

/** Everything a buff can move. A buff is a partial one of these. */
export type Mods = {
  /** Added to that stat on every card the player plays. */
  power: number;
  wit: number;
  heart: number;
  /** Added to a card's own type stat. */
  type: number;
  /** Taken off every stat of every enemy. */
  enemy: number;
  /** Percent more geld from fights. */
  geld: number;
  /** Added to event rolls. */
  roll: number;
  /** Added to the cooldown, in rooms. Negative is faster. */
  cooldown: number;
  /** Above 0, doors show the enemy behind them, not only its type. */
  scout: number;
  /** Above 0, doors hide what is behind them. A map sees through fog. */
  fog: number;
};

const NO_MODS: Mods = {
  power: 0,
  wit: 0,
  heart: 0,
  type: 0,
  enemy: 0,
  geld: 0,
  roll: 0,
  cooldown: 0,
  scout: 0,
  fog: 0,
};

/** How much the doors give away right now. */
export const doorSight = (
  state: Pick<DungeonState, "buffs">,
): "fogged" | "scouted" | "plain" => {
  const mods = modsOf(state);
  return mods.scout > 0 ? "scouted" : mods.fog > 0 ? "fogged" : "plain";
};

export type Buff = {
  name: string;
  /** What it does, in a few words. */
  note: string;
  mods: Partial<Mods>;
  /** Rooms left including the current one, or null for the rest of the run. */
  rooms: number | null;
};

/** Something a shop sells or an event pays. Plain data, stored on the room. */
export type Effect =
  | { kind: "buff"; buff: Buff }
  /** Every card on cooldown comes back now. */
  | { kind: "recover" }
  | { kind: "geld"; amount: number }
  /** One lost fight is survived. */
  | { kind: "ward" }
  /**
   * A card in the hand falls asleep: it rests for `rooms` more rooms. The
   * strongest is the ready card with the biggest type stat.
   */
  | { kind: "sleep"; rooms: number; pick: "random" | "strongest" }
  /**
   * Cards go back into the deck and others are dealt in their place: the whole
   * hand, every card that is resting, or `count` cards at random. The new
   * cards come in ready.
   */
  | { kind: "redraw"; pick: "all" | "resting" | "random"; count?: number }
  /** Several effects at once - a reward with a sting in it. */
  | { kind: "many"; effects: Effect[] }
  /** The three-fight count starts again: the next fight is slot 1. */
  | { kind: "resetLeg" }
  /** A loaded die: the next failed event is rolled again. */
  | { kind: "reroll" }
  /** A strong coffee: wakes one resting card, whenever the player likes. */
  | { kind: "coffee" }
  /** A dungeon item, carried and kept only on a walk-out (`items.ts`). */
  | { kind: "item"; item: string }
  /** Second Wind: the next lost fight is a stalemate instead. */
  | { kind: "secondWind" }
  /** A bounty: the next elite or boss beaten pays double geld. */
  | { kind: "bounty" }
  /** An echo: the next card played doesn't rest afterward. */
  | { kind: "echo" }
  /** Double or nothing: a coin flip, `win` geld or none. */
  | { kind: "gamble"; win: number }
  /** An ally: a chance, at a later stalemate or loss, of the traveler stepping in to win it. */
  | { kind: "ally" }
  /** A tonic, carried for the run and drunk in a fight of the player's choosing. */
  | { kind: "tonic"; tonic: Tonic };

export const modsOf = (state: Pick<DungeonState, "buffs">): Mods => {
  const total = { ...NO_MODS };
  for (const buff of state.buffs) {
    for (const key of Object.keys(buff.mods) as (keyof Mods)[]) {
      total[key] += buff.mods[key] ?? 0;
    }
  }
  return total;
};

/** A hand card as it fights this room: printed stats plus the run's buffs. */
export const buffedCard = (card: BattleCard, mods: Mods): BattleCard => {
  const stats = { ...card.stats };
  for (const type of TYPE_PRIORITY) {
    // A trade-off ware (Glass Cannon) can take stats down, never below nothing.
    stats[type] = Math.max(
      0,
      stats[type] + mods[type] + (type === card.type ? mods.type : 0),
    );
  }
  return { ...card, stats };
};

/** An enemy with the run's hexes applied. A stat never goes below nothing. */
export const weakenedEnemy = (enemy: BattleCard, mods: Mods): BattleCard => {
  if (mods.enemy === 0) return enemy;
  const stats = { ...enemy.stats };
  for (const type of TYPE_PRIORITY) {
    stats[type] = Math.max(0, stats[type] - mods.enemy);
  }
  return { ...enemy, stats };
};

/* -------------------------------------------------------------------------- */
/* Rooms                                                                      */
/* -------------------------------------------------------------------------- */

export type FightTier = "normal" | "elite" | "boss";

export type FightRoom = {
  kind: "fight";
  tier: FightTier;
  enemy: BattleCard;
  /** Geld for winning, before buffs. */
  geld: number;
  /** The enemy is a sneak peek at a card from a set not out yet. */
  preview?: boolean;
  /**
   * A guest boss that took the floor over (`takeOver`), by its card's
   * definition id. Beating it wins that card in place of the usual drop.
   */
  guest?: string;
};

export type ShopOffer = {
  name: string;
  blurb: string;
  price: number;
  effect: Effect;
  sold: boolean;
};

export type ShopRoom = { kind: "shop"; offers: ShopOffer[] };

export type EventRoom = {
  kind: "event";
  title: string;
  text: string;
  /** The stat the played card rolls with. */
  stat: CardType;
  /** `stat + die` has to reach this. */
  target: number;
  reward: Effect;
  /**
   * What failing costs, when it is not the usual one door. An event with a
   * fail effect leaves both doors open.
   */
  failEffect?: Effect;
  passText: string;
  failText: string;
};

export type Room = FightRoom | ShopRoom | EventRoom;

/** What a door, or a room on the path, was - as much as a door's hint says. */
export type RoomTag =
  | { kind: "fight"; tier: FightTier; type: CardType }
  | { kind: "shop" }
  | { kind: "event" };

/** One room the run walked through, for the end-of-run summary. */
export type PathNode = {
  room: RoomTag;
  /** How it went. Absent for a shop, or the room a run walked out of. */
  result?: "won" | "warded" | "fell" | "passed" | "failed";
  /** The door that was not taken to get here. */
  skipped?: RoomTag;
};

/** Running totals for the end-of-run summary. */
export type RunStats = {
  geldEarned: number;
  geldSpent: number;
  eventsPassed: number;
  /** Fights won per hand card, by card name. */
  cardWins: Record<string, number>;
  /**
   * The card id behind each name in `cardWins`, so the summary can find the
   * MVP's art after a redraw has taken it out of the hand. Absent on older runs.
   */
  cardIds?: Record<string, string>;
};

/** The card that won the most fights, and how many. Null before any win. */
export const mvpOf = (
  progress: Pick<DungeonState, "stats">,
): { name: string; wins: number } | null => {
  const [top] = Object.entries(progress.stats.cardWins).sort(
    (a, b) => b[1] - a[1],
  );
  return top && top[1] > 0 ? { name: top[0], wins: top[1] } : null;
};

/** What the last click did, for the top of the message. */
export type Recap = {
  /** The clash, when the click was a card played into a fight. */
  round?: RoundResult;
  /**
   * How that fight went. Not always the round's winner: a second wind turns
   * a loss into a stalemate. Absent on fights recorded before it was kept.
   */
  result?: FightResult;
  /** The traveler stepped in and won the fight (an ally or the brooch). */
  traveler?: boolean;
  lines: string[];
};

/**
 * Everything a run has to remember between clicks. Plain data, stored as json.
 *
 * `step` goes up on every accepted click and every button carries the step it
 * was drawn for, so a double-click or a button on an old message is refused
 * rather than played twice.
 */
export type DungeonState = {
  version: 2;
  /** 1-based number of the current room. */
  depth: number;
  step: number;
  /** "room": the current room is still to be dealt with. "doors": pick the next. */
  phase: "room" | "doors";
  room: Room;
  /** The rooms behind the doors on offer. Fixed when the doors appear. */
  doors: Room[];
  geld: number;
  /** Card id → the depth at which it can be played again. */
  readyAt: Record<string, number>;
  buffs: Buff[];
  wards: number;
  fightsWon: number;
  bossesWon: number;
  /** Door choices since a shop was last on offer. */
  sinceShop: number;
  /** Every room entered, in order. */
  path: PathNode[];
  stats: RunStats;
  /**
   * Cards won from bosses, as the rarity each will be drawn at. They are
   * banked: granted when the run ends, however it ends.
   */
  loot: CardRarity[];
  /** Guest bosses' cards won, by definition id. Banked like `loot`. */
  gifts?: string[];
  /**
   * The ability each guest fought with, by definition id: its card keeps it.
   * Absent for a gift won before this was tracked.
   */
  giftKeywords?: Record<string, string>;
  /**
   * A guest boss met and not beaten yet, by definition id: slipped past with a
   * ward, it can come back for a rematch on a later boss floor.
   */
  rival?: string;
  /**
   * A guest boss's scene, playing over the run: which card's, which part, and
   * the line it's on. Nothing else can be done until it's clicked through.
   */
  scene?: { card: string; part: "intro" | "rematch" | "beaten"; at: number };
  /** The current three-fight keyword match. */
  leg: { rounds: RoundResult[]; states: Record<Side, SideState> };
  /** Legs finished or cut short. Absent on runs from before it was kept. */
  legsDone?: number;
  recap: Recap | null;
  /** Loaded dice held. Each one rerolls a failed event, once. */
  rerolls?: number;
  /** Strong coffees held. Each one wakes a resting card. */
  coffee?: number;
  /** Second Winds held. Each turns a lost fight into a stalemate. */
  secondWinds?: number;
  /** Bounties held. Each doubles the geld of the next elite or boss beaten. */
  bounties?: number;
  /** Echoes held. Each spares the next card played its rest. */
  echoes?: number;
  /** Allies held. Each may turn a stalemate or a loss into a win (`ally`). */
  allies?: number;
  /**
   * The run started with a Traveler's Brooch: at every stalemate or loss the
   * traveler may step in (`ally.brooch`), and the brooch is never spent.
   */
  brooch?: boolean;
  /** Tonics carried. One may be drunk per fight (`primeTonic`). */
  tonics?: Tonic[];
  /** The tonic the next card played into this fight drinks. */
  primed?: Tonic;
  /** The room a tonic was last drunk in: one a fight, stalemates and all. */
  tonicRoom?: number;
  /**
   * Dungeon items found on this run, by catalogue key. Carried, not banked:
   * granted on a walk-out and lost on a fall. Absent on older runs.
   */
  items?: string[];
  /** The dungeon boon the run started with, by catalogue key. */
  boon?: string;
  /**
   * Hand cards waiting to go back into the deck, by id. The engine has no deck,
   * so it only marks them; the store deals their replacements and clears this.
   */
  redraw?: string[];
};

/**
 * The enemy pool and the dice, handed to anything that builds rooms.
 * `preview` is the next unreleased set's cards, for the odd sneak peek, and
 * `hand` the run's hand, for effects that reach into it.
 */
export type RoomSource = {
  pool: BattleCard[];
  preview?: BattleCard[];
  hand?: BattleCard[];
  random?: Random;
  /**
   * Collection pieces that can't drop: someone on the server holds them, or
   * another live run is carrying them. There's one of each per server.
   */
  blockedPieces?: ReadonlySet<string>;
};

/** Pieces this run can't find: the source's, and any it already carries. */
const blockedFor = (
  state: Pick<DungeonState, "items">,
  source: RoomSource,
): Set<string> =>
  new Set([...(source.blockedPieces ?? []), ...(state.items ?? [])]);

/**
 * The cards a dungeon may preview: those of the lowest-numbered set with no
 * card active yet, so work on a later set stays hidden until this one is out.
 * Secret Arts stay secret, and a card without its own art is not ready to show.
 */
export const previewCards = (
  definitions: V2CardDefinitionRecord[],
): V2CardDefinitionRecord[] => {
  const released = new Set(
    definitions
      .filter((definition) => definition.active)
      .map((definition) => definition.set ?? 0),
  );
  const upcoming = definitions
    .map((definition) => definition.set ?? 0)
    .filter((set) => set > 0 && !released.has(set))
    .sort((a, b) => a - b)[0];
  if (upcoming === undefined) return [];
  return definitions.filter(
    (definition) =>
      definition.set === upcoming && !definition.secret_art && !!definition.art,
  );
};

/** A pool card nobody owns, flattened for the engine. The base of an enemy. */
export const enemyCard = (definition: V2CardDefinitionRecord): BattleCard =>
  toBattleCard({
    id: `enemy-${definition.id ?? ""}`,
    user_id: "",
    server_id: "",
    identifier: "",
    card: definition.id ?? "",
    foil: false,
    acquired_from: "dungeon",
    definition,
  });

/* ---------------------------------------------------------------- enemies -- */

/**
 * How an enemy spends the points depth gives it. Enemies are not bound by the
 * stat budget or the spike ceilings - they only have to be interesting.
 */
type Affix = {
  name: string;
  spend: (
    stats: Record<CardType, number>,
    type: CardType,
    points: number,
  ) => void;
};

const others = (type: CardType): CardType[] =>
  TYPE_PRIORITY.filter((other) => other !== type);

const AFFIXES: Affix[] = [
  {
    // Hits like a truck, folds to its counter. A third of its points are lost:
    // with all of them in the stat it attacks with, even its counter lost to it
    // most of the time by room 16, and nearly always by room 36.
    name: "Hulking",
    spend: (stats, type, points) => {
      stats[type] += Math.ceil((points * 2) / 3);
    },
  },
  {
    // Nothing gets through; outlast it on the type wheel.
    name: "Warded",
    spend: (stats, type, points) => {
      const [first, second] = others(type);
      stats[first] += Math.ceil(points / 2);
      stats[second] += Math.floor(points / 2);
    },
  },
  {
    name: "Ancient",
    spend: (stats, type, points) => {
      const each = Math.floor(points / 3);
      for (const stat of TYPE_PRIORITY) stats[stat] += each;
      stats[type] += points - each * 3;
    },
  },
  {
    // Half its points for a stat, the other half traded for a new trick.
    name: "Cunning",
    spend: (stats, type, points) => {
      stats[type] += Math.ceil(points / 2);
    },
  },
];

const RARITY_LADDER: CardRarity[] = ["common", "uncommon", "full_art"];

/** Deeper rooms draw their enemies from better cards. Weights, not percent. */
const tierWeights = (depth: number): Record<CardRarity, number> => ({
  common: Math.max(10, 70 - depth * 6),
  uncommon: 30,
  full_art: Math.max(0, (depth - 3) * 5),
  // Summoned cards are earned from the dungeon, never fought in it.
  summoned: 0,
});

const rollTier = (depth: number, random: Random): CardRarity => {
  const weights = tierWeights(depth);
  let roll = random() * (weights.common + weights.uncommon + weights.full_art);
  for (const rarity of RARITY_LADDER) {
    roll -= weights[rarity];
    if (roll < 0) return rarity;
  }
  return "common";
};

/** The tiers to try, nearest first. A thin pool gets easier before harder. */
const tiersFor = (rarity: CardRarity): CardRarity[] => {
  const index = RARITY_LADDER.indexOf(rarity);
  return [
    rarity,
    ...RARITY_LADDER.slice(0, index).reverse(),
    ...RARITY_LADDER.slice(index + 1),
  ];
};

export const fightGeld = (
  depth: number,
  tier: FightTier,
  config: DungeonConfig = DUNGEON,
): number => {
  const multiplier =
    tier === "boss"
      ? config.geld.boss
      : tier === "elite"
        ? config.geld.elite
        : 1;
  return Math.round(
    (config.geld.base + depth * config.geld.perDepth) * multiplier,
  );
};

/**
 * The points an enemy at `depth` has on top of its printed spread. Negative
 * in the warm-up rooms, where enemies fight below it.
 */
export const enemyPoints = (
  depth: number,
  tier: FightTier,
  config: DungeonConfig = DUNGEON,
): number =>
  Math.floor((depth - 1) * config.enemyPoints.perDepth) +
  Math.floor(Math.max(0, depth - config.deep.from) * config.deep.perDepth) +
  (tier === "boss"
    ? config.enemyPoints.boss
    : tier === "elite"
      ? config.enemyPoints.elite
      : 0) -
  (depth <= config.warmup.rooms ? config.warmup.points : 0);

/**
 * Builds the fight for a room at `depth`, avoiding the types in `avoid` when
 * the pool allows - which is what makes two fight doors a real choice.
 */
export const generateFight = (
  depth: number,
  tier: FightTier,
  { pool, random = Math.random }: RoomSource,
  avoid: CardType[] = [],
  config: DungeonConfig = DUNGEON,
  /** A card from an unreleased set to build the enemy on, in place of a roll. */
  showcase?: BattleCard,
): FightRoom => {
  const typed = pool.filter((card) => !avoid.includes(card.type));
  const candidates = typed.length > 0 ? typed : pool;
  const warmup = depth <= config.warmup.rooms;
  const wanted: CardRarity =
    tier === "boss"
      ? warmup
        ? "uncommon"
        : "full_art"
      : warmup
        ? "common"
        : rollTier(depth, random);
  const ranked = tiersFor(wanted)
    .map((rarity) => candidates.filter((card) => card.rarity === rarity))
    .find((matches) => matches.length > 0)!;
  // Secret Arts are rare in packs and should be rare here too. Rolled only
  // when the tier holds both kinds, so other tiers draw the dice they did.
  const plain = ranked.filter((card) => !card.secretArt);
  const secret = ranked.filter((card) => card.secretArt);
  const kind =
    plain.length > 0 && secret.length > 0
      ? random() < config.secretArtEnemyChance
        ? secret
        : plain
      : ranked;
  const base = showcase ?? pick(kind, random);

  const points = enemyPoints(depth, tier, config);
  const stats = { ...base.stats };
  let name = base.name;
  // An enemy is built on a pool card, and a card has no keyword of its own -
  // copies do. So the enemy rolls one the way a pulled copy would.
  let keyword = rollKeyword(base.rarity, random(), random());

  if (points > 0) {
    const affix = pick(AFFIXES, random);
    affix.spend(stats, base.type, points);
    name = `${affix.name} ${base.name}`;
    if (affix.name === "Cunning") keyword = pick(KEYWORDS, random).slug;
  } else if (points < 0) {
    // Warm-up enemies swing softer than their card says.
    stats[base.type] = Math.max(1, stats[base.type] + points);
    name = `Drowsy ${base.name}`;
  }

  // Anything worth a title fights with a trick, even if its card has none.
  if (tier !== "normal" && !keyword) keyword = pick(KEYWORDS, random).slug;

  // A sneak peek keeps its affix's stats but not its name: the card is the news.
  if (showcase) name = `Sudden ${base.name}`;

  return {
    kind: "fight",
    tier,
    geld: fightGeld(depth, tier, config),
    ...(showcase ? { preview: true } : {}),
    enemy: {
      ...base,
      instanceId: `enemy-${depth}-${Math.floor(random() * 1e9).toString(36)}`,
      name,
      stats,
      keyword,
    },
  };
};

/* ------------------------------------------------------------------ shops -- */

type Ware = Omit<ShopOffer, "sold"> & {
  /** Sold once per run: a second copy would do nothing, or too much. */
  unique?: boolean;
};

const statWare = (name: string, stat: CardType, label: string): Ware => ({
  name,
  blurb: `+1 ${label} on all your cards, for the run`,
  price: 12,
  effect: {
    kind: "buff",
    buff: { name, note: `+1 ${label}`, mods: { [stat]: 1 }, rooms: null },
  },
});

/* A temporary buff bought in a room is ticked once on the way out of it, so
   "the next 3 rooms" is stored as 4. */
const WARES: Ware[] = [
  statWare("Whetstone", "power", "Power"),
  statWare("Puzzle Box", "wit", "Wit"),
  statWare("Locket", "heart", "Heart"),
  {
    name: "War Paint",
    blurb: "+2 to each card's type stat for the next 3 rooms",
    price: 8,
    effect: {
      kind: "buff",
      buff: {
        name: "War Paint",
        note: "+2 type stat",
        mods: { type: 2 },
        rooms: 4,
      },
    },
  },
  {
    name: "Smelling Salts",
    blurb: "Every card on cooldown is ready now",
    price: 8,
    effect: { kind: "recover" },
  },
  {
    name: "Quick Hands",
    blurb: "Cards cool down one room faster, for the run",
    price: 20,
    unique: true,
    effect: {
      kind: "buff",
      buff: {
        name: "Quick Hands",
        note: "cooldowns 1 room shorter",
        mods: { cooldown: -1 },
        rooms: null,
      },
    },
  },
  {
    name: "Lucky Coin",
    blurb: "+1 to every event roll, for the run",
    price: 8,
    effect: {
      kind: "buff",
      buff: {
        name: "Lucky Coin",
        note: "+1 event rolls",
        mods: { roll: 1 },
        rooms: null,
      },
    },
  },
  {
    name: "Deep Pockets",
    blurb: "+25% geld from fights, for the run",
    price: 12,
    effect: {
      kind: "buff",
      buff: {
        name: "Deep Pockets",
        note: "+25% geld",
        mods: { geld: 25 },
        rooms: null,
      },
    },
  },
  {
    name: "Ward Charm",
    blurb: "Survive one lost fight - the charm breaks instead of the run",
    price: 18,
    effect: { kind: "ward" },
  },
  {
    name: "Hex Doll",
    blurb: "Enemies have −1 to every stat for the next 3 rooms",
    price: 10,
    effect: {
      kind: "buff",
      buff: {
        name: "Hex Doll",
        note: "enemies −1 all stats",
        mods: { enemy: 1 },
        rooms: 4,
      },
    },
  }
];

/**
 * Sold from a spare corner of the shelf rather than in place of a regular
 * ware: the hand redraws, put on the regular shelf, crowded out the stat wares
 * and with them about a fifth of a run's depth. The trick wares joined them
 * here for the same reason.
 */
const SPECIALS: Ware[] = [
  {
    name: "Fresh Shuffle",
    blurb: "Swap every resting card for a fresh one from your deck",
    price: 10,
    effect: { kind: "redraw", pick: "resting" },
  },
  {
    name: "Mulligan",
    blurb: "Redeal your whole hand from your deck, every card ready",
    price: 14,
    effect: { kind: "redraw", pick: "all" },
  },
  {
    name: "Treasure Map",
    blurb: "Doors show who's behind them, for 3 door choices",
    price: 8,
    effect: {
      kind: "buff",
      buff: {
        name: "Treasure Map",
        note: "doors show their enemy",
        mods: { scout: 1 },
        rooms: 3,
      },
    },
  },
  {
    name: "Loaded Dice",
    blurb: "Your next failed event is rolled again",
    price: 10,
    effect: { kind: "reroll" },
  },
  {
    name: "Strong Coffee",
    blurb: "Wake any resting card, whenever you like",
    price: 8,
    effect: { kind: "coffee" },
  },
  {
    name: "Second Wind",
    blurb: "Your next lost fight is a stalemate instead: play another card",
    price: 16,
    effect: { kind: "secondWind" },
  },
  {
    name: "Echo Stone",
    blurb: "The next card you play doesn't rest afterward",
    price: 12,
    effect: { kind: "echo" },
  },
  {
    name: "Double or Nothing",
    blurb: "A coin flip: twice what you paid, or nothing",
    price: 10,
    // The win is set from the price actually asked, which rises with depth.
    effect: { kind: "gamble", win: 20 },
  },
  {
    name: "Rally Banner",
    blurb: "+1 to every stat on all your cards for the next 2 rooms",
    price: 10,
    effect: {
      kind: "buff",
      buff: {
        name: "Rally Banner",
        note: "+1 to every stat",
        mods: { power: 1, wit: 1, heart: 1 },
        rooms: 3,
      },
    },
  },
  {
    name: "Glass Cannon",
    blurb: "+4 to each card's type stat, −2 to its others, for the next 3 rooms",
    price: 10,
    effect: {
      kind: "buff",
      buff: {
        name: "Glass Cannon",
        note: "+4 type stat, −2 others",
        // +6 to the type stat and −2 to all three: +4 and −2 in the end.
        mods: { type: 6, power: -2, wit: -2, heart: -2 },
        rooms: 4,
      },
    },
  },
  {
    name: "Bounty Poster",
    blurb: "The next elite or boss you beat pays double geld",
    price: 10,
    effect: { kind: "bounty" },
  }
];

const premiumStat = (name: string, stat: CardType, label: string): Ware => ({
  name,
  blurb: `+2 ${label} on all your cards, for the run`,
  price: 45,
  unique: true,
  effect: {
    kind: "buff",
    buff: { name, note: `+2 ${label}`, mods: { [stat]: 2 }, rooms: null },
  },
});

/**
 * Late-game wares, from `premium.from`, in a corner of their own so they never
 * crowd out the regular shelf. Each point costs more than a regular ware's -
 * a Whetstone is 12 for +1, a Masterwork Whetstone 45 for +2 - and each is
 * sold once a run: stacked, run-long stats snowball, and a deck that is
 * already deep would never stop. Tuned with `simulate.ts --dungeon` to add a
 * room or two to the best decks' runs and leave the rest where they were.
 */
const PREMIUM: Ware[] = [
  premiumStat("Masterwork Whetstone", "power", "Power"),
  premiumStat("Sage's Puzzle Box", "wit", "Wit"),
  premiumStat("Heirloom Locket", "heart", "Heart"),
  {
    name: "Champion's Belt",
    blurb: "+1 to every stat on all your cards, for the run",
    price: 60,
    unique: true,
    effect: {
      kind: "buff",
      buff: {
        name: "Champion's Belt",
        note: "+1 to every stat",
        mods: { power: 1, wit: 1, heart: 1 },
        rooms: null,
      },
    },
  },
  {
    name: "Berserker Draught",
    blurb: "+4 to each card's type stat for the next 3 rooms",
    price: 24,
    effect: {
      kind: "buff",
      buff: {
        name: "Berserker Draught",
        note: "+4 type stat",
        mods: { type: 4 },
        rooms: 4,
      },
    },
  },
];

/** What a ware listed at `price` costs in a shop at `depth`. List price in the warm-up. */
export const shopPrice = (
  price: number,
  depth: number,
  config: DungeonConfig = DUNGEON,
): number =>
  depth <= config.warmup.rooms
    ? price
    : Math.round(price * (1 + (depth - 1) * config.shopInflation));

/**
 * A shop ware by name, for a dungeon boon that starts a run with it in play
 * (`boons.ts`): the boon carries the ware, so the two never drift apart.
 */
export const wareNamed = (
  name: string,
): Omit<Ware, "unique"> | undefined => {
  const found = [...WARES, ...SPECIALS, ...PREMIUM].find((ware) => ware.name === name);
  if (!found) return undefined;
  const { unique: _unique, ...ware } = found;
  return ware;
};

/** A ware on the shelf at `price`. A coin flip pays twice what it cost. */
const priced = (ware: Omit<Ware, "unique">, price: number): ShopOffer => ({
  ...ware,
  price,
  effect:
    ware.effect.kind === "gamble"
      ? { kind: "gamble", win: price * 2 }
      : ware.effect,
  sold: false,
});

const rollSize = (
  weights: Record<TonicSize, number>,
  random: Random,
): TonicSize => {
  const sizes: TonicSize[] = [1, 2, 3];
  let roll = random() * sizes.reduce((sum, size) => sum + weights[size], 0);
  for (const size of sizes) {
    if ((roll -= weights[size]) < 0) return size;
  }
  return 1;
};

export const generateShop = (
  owned: Buff[],
  random: Random = Math.random,
  config: DungeonConfig = DUNGEON,
  depth = 1,
): ShopRoom => {
  const shelf = WARES.filter(
    (ware) => !ware.unique || !owned.some((buff) => buff.name === ware.name),
  );
  const offers: ShopOffer[] = [];

  while (offers.length < config.shopOffers && shelf.length > 0) {
    const index = Math.min(
      shelf.length - 1,
      Math.floor(random() * shelf.length),
    );
    const [{ unique: _unique, ...ware }] = shelf.splice(index, 1);
    offers.push(priced(ware, shopPrice(ware.price, depth, config)));
  }

  if (config.specialChance > 0 && random() < config.specialChance) {
    const { unique: _unique, ...special } = pick(SPECIALS, random);
    offers.push(priced(special, shopPrice(special.price, depth, config)));
  }

  // Rolled only from `premium.from`, so shallower shops draw the dice they did.
  const chance = premiumChance(depth, config);
  if (chance > 0 && random() < chance) {
    const corner = PREMIUM.filter(
      (ware) => !ware.unique || !owned.some((buff) => buff.name === ware.name),
    );
    if (corner.length > 0) {
      const { unique: _unique, ...ware } = pick(corner, random);
      offers.push(priced(ware, shopPrice(ware.price, depth, config)));
    }
  }

  // Tonics last, beside the wares rather than in place of any.
  for (let index = 0; index < config.tonics.offers; index++) {
    const tonic: Tonic = {
      stat: pick(TYPE_PRIORITY, random),
      size: rollSize(config.tonics.weights, random),
    };
    offers.push({
      name: tonicName(tonic),
      blurb: `+${tonic.size} ${STAT_NAME[tonic.stat]} on the card you play, for one fight of your choosing`,
      price: shopPrice(config.tonics.price[tonic.size], depth, config),
      effect: { kind: "tonic", tonic },
      sold: false,
    });
  }

  return { kind: "shop", offers };
};

/* ----------------------------------------------------------------- events -- */

type Encounter = Pick<
  EventRoom,
  "title" | "text" | "stat" | "passText" | "failText" | "failEffect"
> & {
  reward: (depth: number) => Effect;
  /** Only met from this room on (`premium.eventsFrom`): a reward for going deep. */
  deep?: boolean;
  /** Only met before room `ally.until`. */
  early?: boolean;
};

const tempBuff = (name: string, note: string, mods: Partial<Mods>): Effect => ({
  kind: "buff",
  buff: { name, note, mods, rooms: 4 },
});

/** A stat buff that lasts the rest of the run. */
const runBuff = (name: string, note: string, mods: Partial<Mods>): Effect => ({
  kind: "buff",
  buff: { name, note, mods, rooms: null },
});

const ENCOUNTERS: Encounter[] = [
  {
    title: "The Jammed Portcullis",
    text: "A rusted gate blocks a side passage. Something glints behind it.",
    stat: "power",
    reward: (depth) => ({ kind: "geld", amount: 6 + depth }),
    passText: "The gate shrieks upward. A forgotten purse is yours.",
    failText:
      "It does not move, and the noise has closed off the other way round.",
  },
  {
    title: "The Arm-Wrestling Ogre",
    text: "An ogre slaps an elbow onto a barrel and grins at you.",
    stat: "power",
    reward: () => tempBuff("Fired Up", "+2 type stat", { type: 2 }),
    passText:
      "The barrel splinters under the ogre's knuckles. Your hand is buzzing.",
    failText: "The ogre wins, laughs, and bars one of the doors behind you.",
  },
  {
    title: "The Riddling Door",
    text: "A brass face on the door clears its throat and asks you a riddle.",
    stat: "wit",
    reward: () => ({ kind: "recover" }),
    passText: "It opens onto a quiet alcove. Your cards catch their breath.",
    failText: "Wrong. The face sulks, and a lock clicks somewhere ahead.",
  },
  {
    title: "The Sleeping Guard",
    text: "A guard snores at a desk, patrol notes spread out under one hand.",
    stat: "wit",
    reward: () =>
      tempBuff("Stolen Notes", "enemies −1 all stats", { enemy: 1 }),
    passText: "You read every page. You know exactly what is waiting ahead.",
    failText: "The guard stirs. You bolt down the only corridor left.",
  },
  {
    title: "The Gambler's Table",
    text: "Three cups, one pea, and a goblin who is very sure of himself.",
    stat: "wit",
    reward: (depth) => ({ kind: "geld", amount: 8 + depth }),
    passText: "Left cup. The goblin pays up without a word.",
    failText:
      "It was never under any of them. He points you at the exit he prefers.",
  },
  {
    title: "The Weeping Statue",
    text: "A stone figure cries quietly in an alcove, one hand held out.",
    stat: "heart",
    reward: () => ({ kind: "ward" }),
    passText: "It stops crying and presses a charm into your palm.",
    failText: "It turns its face to the wall, and a door grinds shut with it.",
  },
  {
    title: "A Lost Spirit",
    text: "A pale shape drifts in circles, asking the way out.",
    stat: "heart",
    reward: () => ({ kind: "recover" }),
    passText:
      "You walk it to the stairs. It leaves a warmth that wakes your cards.",
    failText: "It does not trust you, and its wailing collapses a passage.",
  },
  {
    title: "The Campfire Stranger",
    text: "Someone is cooking over a small fire and has made far too much.",
    stat: "heart",
    reward: () =>
      tempBuff("Warm Meal", "+1 all stats", { power: 1, wit: 1, heart: 1 }),
    passText: "You share the meal and a story. Everyone feels better for it.",
    failText:
      "You say the wrong thing. The stranger kicks out the fire and blocks a door.",
  },
  /* The ones below cost something other than a door when they go wrong. */
  {
    title: "The Lullaby Bard",
    text: "A bard in a nightcap strums a lute so softly that the torches start to yawn.",
    stat: "wit",
    reward: (depth) => ({ kind: "geld", amount: 6 + depth }),
    failEffect: { kind: "sleep", rooms: 3, pick: "strongest" },
    passText:
      "You hum along deliberately off-key. The bard storms out and forgets the tip jar.",
    failText: "Your best card is snoring before the second verse.",
  },
  {
    title: "The Pickpocket Imp",
    text: "An imp with very fast hands is rifling through your cards and whistling innocently.",
    stat: "power",
    reward: (depth) => ({ kind: "geld", amount: 8 + depth }),
    failEffect: { kind: "redraw", pick: "random", count: 2 },
    passText:
      "You hold him upside down until your cards fall out, along with his lunch money.",
    failText:
      "He's gone with two of your cards and, for some reason, left two others in their place.",
  },
  {
    title: "The Shuffling Corridor",
    text: "The walls slide past each other like a magician's cups. Somewhere, a drumroll.",
    stat: "heart",
    reward: () => ({ kind: "redraw", pick: "resting" }),
    failEffect: { kind: "redraw", pick: "all" },
    passText:
      "You step through at just the right moment, and your tired cards are swapped for fresh ones.",
    failText: "You come out the other end holding a completely different hand.",
  },
  {
    title: "The Suspiciously Comfy Bed",
    text: "A four-poster bed sits in the middle of the corridor. The pillows are perfect. It's a trap. Probably.",
    stat: "power",
    reward: () => ({ kind: "recover" }),
    failEffect: { kind: "sleep", rooms: 2, pick: "random" },
    passText:
      "You lie down for exactly one minute and spring back up. Every card is ready.",
    failText: 'Someone lies down for "just five minutes".',
  },
  {
    title: "The Fog Machine",
    text: "A wizard is testing a fog machine. It is working far, far too well.",
    stat: "wit",
    reward: () => ({
      kind: "buff",
      buff: {
        name: "Clear Eyes",
        note: "doors show their enemy",
        mods: { scout: 1 },
        rooms: 3,
      },
    }),
    // One room: it is gone once a door has been taken.
    failEffect: {
      kind: "buff",
      buff: { name: "Fog", note: "doors hidden", mods: { fog: 1 }, rooms: 1 },
    },
    passText:
      "You find the off switch. The wizard is furious, and you can see for miles.",
    failText: "You can't see your own hand, let alone the doors.",
  },
  {
    title: "The Cursed Idol",
    text: "A golden idol with ruby eyes. Its plaque reads DO NOT TOUCH. Its other plaque reads PLEASE TOUCH.",
    stat: "power",
    reward: (depth) => ({
      kind: "many",
      effects: [
        { kind: "geld", amount: 14 + 2 * depth },
        { kind: "sleep", rooms: 2, pick: "random" },
      ],
    }),
    failEffect: { kind: "sleep", rooms: 2, pick: "random" },
    passText:
      "You pry the rubies loose. The empty sockets somehow still glare at you.",
    failText: "The idol is unimpressed, and curses you with a nap anyway.",
  },
  {
    title: "The Echo Chamber",
    text: "A cave that repeats everything you say, a little louder and a little later.",
    stat: "heart",
    reward: (depth) => ({
      kind: "many",
      effects: [{ kind: "geld", amount: 4 + depth }, { kind: "resetLeg" }],
    }),
    passText:
      "You shout your own name and it comes back to you as a fresh start.",
    failText:
      "It only repeats your worst joke, forever. You leave by the nearest exit.",
  },
  /*
   * Stat buffs. A run-long one is worth a regular stat ware (+1 to one stat),
   * a passing roll in place of 12 geld and up; the temporary ones sit with War
   * Paint and the Rally Banner.
   */
  {
    title: "The Training Dummy",
    text: "A straw dummy in a dented helmet. Someone has drawn an angry face on it.",
    stat: "power",
    reward: () => runBuff("Calloused Knuckles", "+1 Power", { power: 1 }),
    passText: "The dummy flies across the room. Your cards hit harder for it.",
    failText: "The dummy wobbles back and knocks you through the nearest door.",
  },
  {
    title: "The Forgotten Library",
    text: "Shelves to the ceiling, and one book left open on a lectern.",
    stat: "wit",
    reward: () => runBuff("Margin Notes", "+1 Wit", { wit: 1 }),
    passText: "Someone clever wrote in the margins. Now you know it too.",
    failText: "The librarian's ghost shushes you out of a side door.",
  },
  {
    title: "The Wishing Well",
    text: "A mossy well. The bottom glitters with coins and, apparently, sincerity.",
    stat: "heart",
    reward: () => runBuff("Good Wish", "+1 Heart", { heart: 1 }),
    passText: "You wish for your friends, not yourself. The well approves.",
    failText: "The well spits your coin back out, and a door slams in sympathy.",
  },
  {
    title: "The Sparring Master",
    text: "An old woman with a bamboo staff beckons you onto her mat.",
    stat: "power",
    reward: () => ({
      kind: "buff",
      buff: { name: "Sharp Form", note: "+3 type stat", mods: { type: 3 }, rooms: 3 },
    }),
    passText: "You last three rounds. She nods, once. Your stance feels perfect.",
    failText: "You're on your back before you see the staff move. She points to the door.",
  },
  /* Early in the dungeon only. */
  {
    title: "The Stranded Traveler",
    text: "Someone is wedged under a fallen beam, waving sheepishly.",
    stat: "power",
    early: true,
    reward: () => ({ kind: "ally" }),
    passText:
      "You heave the beam aside. \"I owe you one,\" they say. \"I'll be around.\"",
    failText: "The beam won't budge. They wave you on, and a door shuts behind you.",
  },
  /* Deep in the dungeon only: bigger, for the runs that get there. */
  {
    title: "The Hot Spring",
    text: "Steam curls off a pool deep under the mountain. It smells faintly of oranges.",
    stat: "heart",
    deep: true,
    reward: () =>
      tempBuff("Restored", "+2 to every stat", { power: 2, wit: 2, heart: 2 }),
    passText: "You soak until the aches are gone. Everyone comes out glowing.",
    failText: "It's boiling. You leap out, yelping, and through the only door you can find.",
  },
  {
    title: "The Fallen Champion's Shrine",
    text: "A suit of armour kneels before an altar, its sword offered hilt-first.",
    stat: "wit",
    deep: true,
    reward: () =>
      runBuff("Champion's Oath", "+1 type stat", { type: 1 }),
    passText: "You read the oath on the blade aloud. The armour bows its head to you.",
    failText: "You mispronounce the oath. The armour stands up, and you leave quickly.",
  },
];

export const eventTarget = (
  depth: number,
  config: DungeonConfig = DUNGEON,
): number =>
  config.event.baseTarget + Math.floor(depth / config.event.depthPerPoint);

export const generateEvent = (
  depth: number,
  random: Random = Math.random,
  config: DungeonConfig = DUNGEON,
): EventRoom => {
  // Deep encounters join the table from `premium.eventsFrom`.
  const table = ENCOUNTERS.filter(
    (encounter) =>
      (!encounter.deep || depth >= config.premium.eventsFrom) &&
      (!encounter.early || depth < config.ally.until),
  );
  const { reward, deep: _deep, early: _early, ...encounter } = pick(
    table,
    random,
  );
  return {
    kind: "event",
    ...encounter,
    target: eventTarget(depth, config),
    reward: reward(depth),
  };
};

/** The chance, 0-1, that `card` passes `room` with the run's buffs applied. */
export const eventChance = (
  room: EventRoom,
  card: BattleCard,
  mods: Mods,
  config: DungeonConfig = DUNGEON,
): number => {
  const needed =
    room.target - buffedCard(card, mods).stats[room.stat] - mods.roll;
  const passing = config.event.die - needed + 1;
  return Math.min(1, Math.max(0, passing / config.event.die));
};

/* ------------------------------------------------------------------ items -- */

type ItemRoll = {
  state: Pick<DungeonState, "items">;
  source: RoomSource;
  depth: number;
  config: DungeonConfig;
};

/** An item for a room at `depth`, if its source's chance comes up. */
const maybeItem = (
  { state, source, depth, config }: ItemRoll,
  share: number,
): string | null => {
  const chance = itemChance(depth, config) * share;
  const random = source.random ?? Math.random;
  if (chance <= 0 || random() >= chance) return null;
  return rollItem(depth, blockedFor(state, source), random);
};

/** Now and then a shop deep in the dungeon has an item on its shelf, at a premium. */
const withShopItem = (
  shop: ShopRoom,
  state: ItemRoll["state"],
  source: RoomSource,
  depth: number,
  config: DungeonConfig,
): ShopRoom => {
  const key = maybeItem({ state, source, depth, config }, config.items.shop);
  const item = key ? itemByKey(key) : undefined;
  if (!key || !item) return shop;
  return {
    ...shop,
    offers: [
      ...shop.offers,
      {
        name: item.name,
        // Short, for a narrow shelf tile: what kind of thing it is, and the
        // catch. The satchel has the full description.
        blurb:
          item.kind === "piece"
            ? "Keep it only if you walk out"
            : `${KIND_LABEL[item.kind][0].toUpperCase()}${KIND_LABEL[item.kind].slice(1)}, kept if you walk out`,
        price: shopPrice(config.items.price[item.tier], depth, config),
        effect: { kind: "item", item: key },
        sold: false,
      },
    ],
  };
};

/** Now and then an event deep in the dungeon offers an item in place of its reward. */
const withEventItem = (
  event: EventRoom,
  state: ItemRoll["state"],
  source: RoomSource,
  depth: number,
  config: DungeonConfig,
): EventRoom => {
  const key = maybeItem({ state, source, depth, config }, config.items.event);
  const item = key ? itemByKey(key) : undefined;
  if (!key || !item) return event;
  return {
    ...event,
    reward: { kind: "item", item: key },
    passText: `${event.passText} Tucked behind it: **${item.name}**.`,
  };
};

/* ------------------------------------------------------------------ doors -- */

/**
 * Builds the rooms behind the doors out of a room at `depth`.
 *
 * One door is always a fight, and after a shop or an event both are: a run
 * cannot be walked through on side rooms. `restricted` - the price of a failed
 * event - leaves a single fight door and no choice.
 */
export const generateDoors = (
  state: Pick<DungeonState, "depth" | "room" | "buffs"> & {
    sinceShop?: number;
    items?: string[];
  },
  source: RoomSource,
  restricted = false,
  config: DungeonConfig = DUNGEON,
): Room[] => {
  const random = source.random ?? Math.random;
  const depth = state.depth + 1;
  const fight = (tier: FightTier, avoid: CardType[] = []) =>
    generateFight(depth, tier, source, avoid, config);

  if (depth % config.bossEvery === 0) {
    const first = fight("boss");
    return restricted ? [first] : [first, fight("boss", [first.enemy.type])];
  }

  // Rolled only when there is a set to preview, so a source without one
  // draws the same dice it always did.
  const preview = source.preview ?? [];
  const showcase =
    preview.length > 0 &&
    config.previewEvery > 0 &&
    random() * config.previewEvery < 1
      ? pick(preview, random)
      : undefined;

  const first = generateFight(depth, "normal", source, [], config, showcase);
  if (restricted) return [first];

  const odds = { ...config.doorOdds };
  if (depth < config.eliteFrom) odds.elite = 0;
  if (state.room.kind !== "fight") {
    odds.shop = 0;
    odds.event = 0;
  }

  // Overdue for a shop, and this is a choice that is allowed to hold one.
  const owed = odds.shop > 0 && (state.sinceShop ?? 0) >= config.shopPity;

  let roll = random() * (odds.fight + odds.elite + odds.shop + odds.event);
  const second: Room =
    owed || (roll -= odds.shop) < 0
      ? withShopItem(
          generateShop(state.buffs, random, config, depth),
          state,
          source,
          depth,
          config,
        )
      : (roll -= odds.event) < 0
        ? withEventItem(
            generateEvent(depth, random, config),
            state,
            source,
            depth,
            config,
          )
        : (roll -= odds.elite) < 0
          ? fight("elite", [first.enemy.type])
          : fight("normal", [first.enemy.type]);

  // Shuffled, so the plain fight is not always the left-hand door.
  return random() < 0.5 ? [first, second] : [second, first];
};

/* -------------------------------------------------------------------------- */
/* The run                                                                    */
/* -------------------------------------------------------------------------- */

const freshLeg = (): DungeonState["leg"] => ({
  rounds: [],
  states: { challenger: createSideState(), defender: createSideState() },
});

export const tagOf = (room: Room): RoomTag =>
  room.kind === "fight"
    ? { kind: "fight", tier: room.tier, type: room.enemy.type }
    : { kind: room.kind };

/** Records how the current room went on the run's path. */
const mark = (state: DungeonState, result: PathNode["result"]): void => {
  const node = state.path.at(-1);
  if (node) node.result = result;
};

/** Room 1 is always a plain fight. Null only when the pool is empty. */
export const createRun = (
  source: RoomSource,
  config: DungeonConfig = DUNGEON,
): DungeonState | null => {
  if (source.pool.length === 0) return null;
  const room = generateFight(1, "normal", source, [], config);

  return {
    version: 2,
    depth: 1,
    step: 0,
    phase: "room",
    room,
    doors: [],
    geld: 0,
    readyAt: {},
    buffs: [],
    wards: config.startingWards,
    fightsWon: 0,
    bossesWon: 0,
    sinceShop: 0,
    path: [{ room: tagOf(room) }],
    stats: { geldEarned: 0, geldSpent: 0, eventsPassed: 0, cardWins: {} },
    loot: [],
    leg: freshLeg(),
    legsDone: 0,
    recap: null,
  };
};

/** The chance, 0-100, that boss number `boss` (1-based) drops a full-art. */
export const bossFullArtChance = (
  boss: number,
  config: DungeonConfig = DUNGEON,
): number => {
  const odds = config.bossFullArtOdds;
  return odds[Math.min(odds.length, Math.max(1, boss)) - 1] ?? 0;
};

/** Rooms until `cardId` can be played again. 0 is ready. */
export const cooldownLeft = (state: DungeonState, cardId: string): number =>
  Math.max(0, (state.readyAt[cardId] ?? 0) - state.depth);

/** The slot the next fight is, in its three-fight keyword match. 1-based. */
export const nextSlot = (
  state: DungeonState,
  config: DungeonConfig = DUNGEON,
): number => (state.leg.rounds.length % config.legLength) + 1;

/**
 * Legs behind the current one. Runs from before the count was kept estimate it
 * from the fights they won, which misses only stalemates and reset events.
 */
const legsDone = (
  state: DungeonState,
  config: DungeonConfig = DUNGEON,
): number => {
  if (state.legsDone !== undefined) return state.legsDone;
  const won = state.path.filter(
    ({ room, result }) =>
      room.kind === "fight" && (result === "won" || result === "warded"),
  ).length;
  return Math.max(
    0,
    Math.floor((won - state.leg.rounds.length) / config.legLength),
  );
};

/** The leg the next fight is in, counting from 1. */
export const nextLeg = (
  state: DungeonState,
  config: DungeonConfig = DUNGEON,
): number =>
  legsDone(state, config) +
  (state.leg.rounds.length >= config.legLength ? 2 : 1);

/** Puts a ready card to sleep. Returns what happened, for the recap. */
const putToSleep = (
  state: DungeonState,
  effect: Extract<Effect, { kind: "sleep" }>,
  source: RoomSource,
): string[] => {
  const awake = (source.hand ?? []).filter(
    (card) => cooldownLeft(state, card.instanceId) === 0,
  );
  if (awake.length === 0)
    return ["💤 Every card is already resting, so nobody nods off."];

  const sleeper =
    effect.pick === "strongest"
      ? awake.reduce((best, card) =>
          card.stats[card.type] > best.stats[best.type] ? card : best,
        )
      : pick(awake, source.random ?? Math.random);
  state.readyAt[sleeper.instanceId] = Math.max(
    state.readyAt[sleeper.instanceId] ?? 0,
    state.depth + effect.rooms + 1,
  );
  return [`💤 **${sleeper.name}** falls asleep for ${effect.rooms} rooms.`];
};

/** The hand cards a redraw sends back to the deck, by id, in hand order. */
const redrawIds = (
  state: DungeonState,
  effect: Extract<Effect, { kind: "redraw" }>,
  source: RoomSource,
): string[] => {
  const ids = (source.hand ?? []).map((card) => card.instanceId);
  if (effect.pick === "all") return ids;
  if (effect.pick === "resting") {
    return ids.filter((id) => cooldownLeft(state, id) > 0);
  }

  const random = source.random ?? Math.random;
  const left = [...ids];
  const chosen = new Set<string>();
  while (chosen.size < (effect.count ?? 1) && left.length > 0) {
    chosen.add(
      left.splice(
        Math.min(left.length - 1, Math.floor(random() * left.length)),
        1,
      )[0],
    );
  }
  return ids.filter((id) => chosen.has(id));
};

/** Applies an effect. Returns any lines it has to add to the recap. */
export const applyEffect = (
  state: DungeonState,
  effect: Effect,
  source: RoomSource = { pool: [] },
): string[] => {
  switch (effect.kind) {
    case "buff":
      state.buffs.push(structuredClone(effect.buff));
      return [];
    case "recover":
      state.readyAt = {};
      return [];
    case "geld":
      state.geld += effect.amount;
      return [];
    case "ward":
      state.wards += 1;
      return [];
    case "sleep":
      return putToSleep(state, effect, source);
    case "redraw": {
      const ids = redrawIds(state, effect, source);
      if (ids.length === 0)
        return ["🔀 Nothing to swap - every card is ready."];
      state.redraw = [...new Set([...(state.redraw ?? []), ...ids])];
      return [];
    }
    case "many":
      return effect.effects.flatMap((each) => applyEffect(state, each, source));
    case "resetLeg":
      if (state.leg.rounds.length > 0) state.legsDone = legsDone(state) + 1;
      state.leg = freshLeg();
      return ["🔁 The fight count starts over: your next fight is **slot 1**."];
    case "reroll":
      state.rerolls = (state.rerolls ?? 0) + 1;
      return [];
    case "coffee":
      state.coffee = (state.coffee ?? 0) + 1;
      return [];
    case "item":
      state.items = [...(state.items ?? []), effect.item];
      return [
        `🎒 **${itemByKey(effect.item)?.name ?? "An item"}** goes in your pack. It's yours if you walk out.`,
      ];
    case "secondWind":
      state.secondWinds = (state.secondWinds ?? 0) + 1;
      return [];
    case "bounty":
      state.bounties = (state.bounties ?? 0) + 1;
      return [];
    case "echo":
      state.echoes = (state.echoes ?? 0) + 1;
      return [];
    case "ally":
      state.allies = (state.allies ?? 0) + 1;
      return [];
    case "tonic":
      state.tonics = [...(state.tonics ?? []), effect.tonic];
      return [];
    case "gamble": {
      const random = source.random ?? Math.random;
      if (random() < 0.5) {
        state.geld += effect.win;
        state.stats.geldEarned += effect.win;
        return [`🪙 Heads! **+${effect.win} geld**.`];
      }
      return ["🪙 Tails. Nothing this time."];
    }
  }
};

/** What an effect is, said in a few words. */
export const describeEffect = (effect: Effect): string => {
  switch (effect.kind) {
    case "buff": {
      const { buff } = effect;
      // Fog and maps are about doors, and last a number of door choices.
      const doors = !!(buff.mods.scout || buff.mods.fog);
      const span =
        buff.rooms === null
          ? ""
          : doors
            ? buff.rooms === 1
              ? ", for the next doors"
              : `, for the next ${buff.rooms} door choices`
            : `, next ${buff.rooms - 1} rooms`;
      return `${buff.name} (${buff.note}${span})`;
    }
    case "recover":
      return "every card on cooldown is ready";
    case "geld":
      return `${effect.amount} geld`;
    case "ward":
      return "a ward charm";
    case "sleep":
      return `${effect.pick === "strongest" ? "your strongest ready card" : "a ready card"} falls asleep for ${effect.rooms} rooms`;
    case "redraw":
      return effect.pick === "all"
        ? "your whole hand is redealt from your deck"
        : effect.pick === "resting"
          ? "every resting card is swapped for a fresh one from your deck"
          : `${effect.count ?? 1} random cards are swapped for others from your deck`;
    case "many":
      return effect.effects.map(describeEffect).join(", and ");
    case "resetLeg":
      return "your next fight counts as slot 1 again";
    case "reroll":
      return "a loaded die (your next failed event is rolled again)";
    case "coffee":
      return "a strong coffee (wake any resting card, whenever you like)";
    case "item": {
      const item = itemByKey(effect.item);
      return item ? `${item.emoji} ${item.name}` : "a dungeon item";
    }
    case "secondWind":
      return "a second wind (your next lost fight is a stalemate instead)";
    case "bounty":
      return "a bounty (the next elite or boss you beat pays double geld)";
    case "echo":
      return "an echo (the next card you play doesn't rest)";
    case "gamble":
      return `a coin flip for ${effect.win} geld`;
    case "ally":
      return "an ally (the traveler may step in to win a later stalemate or loss)";
    case "tonic":
      return `a ${tonicName(effect.tonic)} (drink it in any one fight)`;
  }
};

/**
 * Puts a played card to rest - unless an echo is held, which is spent to keep
 * it ready. Returns the line that says so, or null.
 */
const startCooldown = (
  state: DungeonState,
  card: Pick<BattleCard, "instanceId" | "name">,
  config: DungeonConfig,
): string | null => {
  if ((state.echoes ?? 0) > 0) {
    state.echoes = (state.echoes ?? 0) - 1;
    return `🔔 The Echo Stone rings: **${card.name}** is ready again straight away.`;
  }
  const rooms = Math.max(0, config.cooldownRooms + modsOf(state).cooldown);
  if (rooms > 0) state.readyAt[card.instanceId] = state.depth + rooms + 1;
  return null;
};

const openDoors = (
  state: DungeonState,
  source: RoomSource,
  restricted: boolean,
  config: DungeonConfig,
): void => {
  state.doors = generateDoors(state, source, restricted, config);
  state.sinceShop = state.doors.some((door) => door.kind === "shop")
    ? 0
    : state.sinceShop + 1;
  state.phase = "doors";
};

/** Copies the state for a move, and checks the move is legal right now. */
const begin = <K extends Room["kind"]>(
  state: DungeonState,
  kind: K,
): DungeonState & { room: Extract<Room, { kind: K }> } => {
  if (state.scene) refuse("Finish the scene first.");
  if (state.phase !== "room" || state.room.kind !== kind) {
    refuse("That isn't something you can do in this room.");
  }
  const next = structuredClone(state);
  next.step += 1;
  return next as DungeonState & { room: Extract<Room, { kind: K }> };
};

const assertReady = (state: DungeonState, card: BattleCard): void => {
  if (cooldownLeft(state, card.instanceId) > 0) {
    refuse(`${card.name} is still on cooldown.`);
  }
};

export type FightResult =
  /** The room is cleared and the doors are open. */
  | "won"
  /** A draw: the enemy still stands and another card has to be played. */
  | "stalemate"
  /** Lost, but a ward charm broke instead of the run. */
  | "warded"
  /** Lost. The run is over. */
  | "fell";

export type FightOutcome = {
  state: DungeonState;
  round: RoundResult;
  result: FightResult;
};

/**
 * The round `card` fights against `printedEnemy` in `leg`: the run's buffs
 * on the card, its weakening on the enemy, and the leg's earlier fights as both
 * lineups. Mutates `leg`'s side states as a played round does.
 */
const fightRound = (
  state: DungeonState,
  printedEnemy: BattleCard,
  leg: DungeonState["leg"],
  card: BattleCard,
  rules: BattleRules,
  config: DungeonConfig,
): RoundResult => {
  const mods = modsOf(state);
  const player = buffedCard(withTonic(card, state.primed), mods);
  const enemy = weakenedEnemy(printedEnemy, mods);
  const { rounds, states } = leg;
  return resolveRound({
    slot: rounds.length + 1,
    lineupLength: config.legLength,
    challengerCard: player,
    defenderCard: enemy,
    challengerState: states.challenger,
    defenderState: states.defender,
    rules,
    challengerLineup: [
      ...rounds.map((played) => played.challenger.card),
      player,
    ],
    defenderLineup: [...rounds.map((played) => played.defender.card), enemy],
    history: rounds,
  });
};

/**
 * The round `card` would fight if played into the current room now, for
 * saying what its ability will do. Plays nothing: the run is left as it was.
 */
export const previewRound = (
  state: DungeonState,
  card: BattleCard,
  rules: BattleRules = RULES,
  config: DungeonConfig = DUNGEON,
): RoundResult => {
  if (state.room.kind !== "fight") throw new Error("Not a fight room.");
  const leg =
    state.leg.rounds.length >= config.legLength
      ? freshLeg()
      : structuredClone(state.leg);
  return fightRound(state, state.room.enemy, leg, card, rules, config);
};

/**
 * Plays `card` into the current fight.
 *
 * Never mutates the state it is given, so a failed write cannot leave a run
 * half-advanced. For keywords that read a lineup, the player's is the cards
 * played so far this leg plus this one.
 */
export const playFight = (
  state: DungeonState,
  card: BattleCard,
  source: RoomSource,
  rules: BattleRules = RULES,
  config: DungeonConfig = DUNGEON,
): FightOutcome => {
  assertReady(state, card);
  const next = begin(state, "fight");
  const mods = modsOf(next);

  if (next.leg.rounds.length >= config.legLength) {
    next.legsDone = legsDone(next, config) + 1;
    next.leg = freshLeg();
  }
  const { rounds, states } = next.leg;

  const round = fightRound(
    next,
    next.room.enemy,
    next.leg,
    card,
    rules,
    config,
  );

  recordRound(round, states.challenger, states.defender);
  rounds.push(round);
  const echoed = startCooldown(next, card, config);

  let result: FightResult;
  const lines: string[] = [];

  // A readied tonic is drunk by this card, and spent whatever comes of it.
  if (next.primed) {
    const primed = next.primed;
    const held = [...(next.tonics ?? [])];
    held.splice(
      held.findIndex((tonic) => sameTonic(tonic, primed)),
      1,
    );
    next.tonics = held;
    next.tonicRoom = next.depth;
    delete next.primed;
    lines.push(`🧪 **${card.name}** drinks a **${tonicName(primed)}**.`);
  }

  // The traveler rolls at a stalemate or a loss, before anything else catches
  // it: an ally held from the event first, spent when it fires, then a
  // brooch's, which never is. Rolled only while one is held, so other runs
  // draw the dice they did.
  let ally = false;
  if (round.winner !== PLAYER_SIDE) {
    const random = source.random ?? Math.random;
    if ((next.allies ?? 0) > 0 && random() < config.ally.chance) {
      ally = true;
      next.allies = (next.allies ?? 0) - 1;
      lines.push(
        "🤜 **The traveler you rescued** bursts in to help and tips the scales. The ally is spent.",
      );
    } else if (next.brooch && random() < config.ally.brooch) {
      ally = true;
      lines.push(
        "💠 Your brooch glints and **the traveler** bursts in to help, tipping the scales.",
      );
    }
  }

  if (round.winner === PLAYER_SIDE || ally) {
    result = "won";
    // A bounty doubles what an elite or a boss pays, and is spent on it.
    const bounty =
      (next.bounties ?? 0) > 0 && next.room.tier !== "normal" ? 2 : 1;
    if (bounty > 1) next.bounties = (next.bounties ?? 0) - 1;
    const geld = Math.floor(next.room.geld * (1 + mods.geld / 100)) * bounty;
    next.geld += geld;
    next.stats.geldEarned += geld;
    next.stats.cardWins[card.name] = (next.stats.cardWins[card.name] ?? 0) + 1;
    next.stats.cardIds = { ...next.stats.cardIds, [card.name]: card.instanceId };
    next.fightsWon += 1;
    mark(next, "won");
    lines.push(
      `✅ **${next.room.enemy.name}** falls · **+${geld} geld**${bounty > 1 ? " · 📜 bounty claimed, double geld" : ""}`,
    );

    if (next.room.tier === "boss") {
      next.bossesWon += 1;
      const random = source.random ?? Math.random;
      if (next.room.guest) {
        next.gifts = [...(next.gifts ?? []), next.room.guest];
        next.giftKeywords = {
          ...next.giftKeywords,
          [next.room.guest]: next.room.enemy.keyword,
        };
        delete next.rival;
        next.scene = { card: next.room.guest, part: "beaten", at: 0 };
        lines.push(
          `🎁 You win **${next.room.enemy.name}'s own card**, banked: it's yours when the run ends, however it ends.`,
        );
      } else {
        const rarity: CardRarity =
          random() * 100 < bossFullArtChance(next.bossesWon, config)
            ? "full_art"
            : "uncommon";
        next.loot.push(rarity);
        lines.push(
          `${CARD_EMOJI} The boss drops ${rarity === "full_art" ? "a **full-art** card" : "an **uncommon** card"}, banked: it's yours when the run ends, however it ends.`,
        );
      }

      // Rolled only from the depth items can drop at, so shallower runs
      // draw exactly the dice they always did.
      const chance = itemChance(next.depth, config) * config.items.boss;
      if (chance > 0 && random() < chance) {
        const item = rollItem(next.depth, blockedFor(next, source), random);
        next.items = [...(next.items ?? []), item];
        lines.push(
          `🎒 It drops **${itemByKey(item)?.name}** too, carried: it's yours only if you walk out.`,
        );
      }
    }
    openDoors(next, source, false, config);
  } else if (round.winner === "draw") {
    result = "stalemate";
    lines.push(
      `🤝 A stalemate: **${next.room.enemy.name}** is still standing. Play another card.`,
    );
  } else if ((next.secondWinds ?? 0) > 0) {
    // Before a ward: a second wind keeps the fight going rather than giving it up.
    result = "stalemate";
    next.secondWinds = (next.secondWinds ?? 0) - 1;
    lines.push(
      `💨 **${next.room.enemy.name}** wins the clash, but you catch your second wind. It's still standing - play another card.`,
    );
  } else if (next.wards > 0) {
    result = "warded";
    next.wards -= 1;
    mark(next, "warded");
    lines.push(
      `🛡️ **${next.room.enemy.name}** wins, but your ward charm shatters and you slip past. No geld.`,
    );
    openDoors(next, source, false, config);
  } else {
    result = "fell";
    mark(next, "fell");
    lines.push(`💀 **${next.room.enemy.name}** wins. The run ends here.`);
  }

  if (echoed) lines.push(echoed);
  // A blank line sets the outcome apart from the clash above it.
  next.recap = {
    round,
    result,
    ...(ally ? { traveler: true } : {}),
    lines: ["", ...lines],
  };
  return { state: next, round, result };
};

export type EventOutcome = {
  state: DungeonState;
  passed: boolean;
  die: number;
  total: number;
};

/** Plays `card` at the current event: its stat plus a die against the target. */
export const playEvent = (
  state: DungeonState,
  card: BattleCard,
  source: RoomSource,
  config: DungeonConfig = DUNGEON,
): EventOutcome => {
  assertReady(state, card);
  const next = begin(state, "event");
  const mods = modsOf(next);
  const random = source.random ?? Math.random;
  const room = next.room;

  const stat = buffedCard(card, mods).stats[room.stat];
  const roll = () =>
    1 + Math.min(config.event.die - 1, Math.floor(random() * config.event.die));
  const first = roll();
  // A loaded die is spent on the first roll that fails, and only then.
  const rerolled =
    stat + mods.roll + first < room.target && (next.rerolls ?? 0) > 0
      ? roll()
      : null;
  if (rerolled !== null) next.rerolls = (next.rerolls ?? 0) - 1;
  const die = rerolled ?? first;
  const total = stat + mods.roll + die;
  const passed = total >= room.target;

  const echoed = startCooldown(next, card, config);
  const effect = passed ? room.reward : room.failEffect;
  const effectLines = effect ? applyEffect(next, effect, source) : [];
  if (passed) {
    next.stats.eventsPassed += 1;
    if (room.reward.kind === "geld")
      next.stats.geldEarned += room.reward.amount;
  }
  mark(next, passed ? "passed" : "failed");

  const working = `${stat}${mods.roll ? ` + ${mods.roll}` : ""} + 🎲 ${die} = **${total}** vs ${room.target}`;
  next.recap = {
    lines: [
      ...(rerolled !== null
        ? [`🎲 A **${first}** isn't enough. The loaded die rolls again...`]
        : []),
      `**${room.title}**`,
      `${card.name} rolls ${working} · ${passed ? "✅ passed" : "❌ failed"}`,
      "",
      `_${passed ? room.passText : room.failText}_`,
      passed
        ? `✨ You gain ${describeEffect(room.reward)}.`
        : `💢 ${failCost(room)}`,
      ...effectLines,
      ...(echoed ? [echoed] : []),
    ],
  };

  openDoors(next, source, !passed && !room.failEffect, config);
  return { state: next, passed, die, total };
};

/** What failing an event costs, said as a sentence. */
export const failCost = (room: EventRoom): string =>
  room.failEffect
    ? `${capitalise(describeEffect(room.failEffect))}.`
    : "Only one door is left open.";

const capitalise = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** Spends a strong coffee on a resting card in hand. Allowed in any room. */
export const drinkCoffee = (
  state: DungeonState,
  card: BattleCard,
): DungeonState => {
  if ((state.coffee ?? 0) <= 0) refuse("You're out of coffee.");
  if (cooldownLeft(state, card.instanceId) === 0)
    refuse(`${card.name} is already awake.`);
  const next = structuredClone(state);
  next.step += 1;
  next.coffee = (next.coffee ?? 0) - 1;
  delete next.readyAt[card.instanceId];
  next.recap = {
    lines: [`☕ **${card.name}** drinks a strong coffee and is wide awake.`],
  };
  return next;
};

/**
 * Readies a tonic for the next card played into this fight, or with null puts
 * a readied one back. One tonic a fight: after one is drunk, the room is done
 * with them, stalemates and all.
 */
export const primeTonic = (
  state: DungeonState,
  tonic: Tonic | null,
): DungeonState => {
  if (state.phase !== "room" || state.room.kind !== "fight")
    refuse("Tonics are drunk in a fight.");
  const next = structuredClone(state);
  next.step += 1;

  if (!tonic) {
    if (!next.primed) refuse("No tonic is readied.");
    next.recap = {
      lines: [`🧪 You put the **${tonicName(next.primed!)}** back.`],
    };
    delete next.primed;
    return next;
  }
  if (next.tonicRoom === next.depth)
    refuse("You've had your tonic for this fight: one a fight.");
  if (!(next.tonics ?? []).some((held) => sameTonic(held, tonic)))
    refuse(`You don't have a ${tonicName(tonic)}.`);

  next.primed = tonic;
  next.recap = {
    lines: [
      `🧪 **${tonicName(tonic)}** readied: the next card you play into this fight drinks it.`,
    ],
  };
  return next;
};

/** Walks past an event with no card to spare. Counts as failing it. */
export const skipEvent = (
  state: DungeonState,
  source: RoomSource,
  config: DungeonConfig = DUNGEON,
): DungeonState => {
  const next = begin(state, "event");
  mark(next, "failed");
  const { failEffect } = next.room;
  next.recap = {
    lines: [
      `**${next.room.title}** · you leave it alone`,
      "",
      `_${next.room.failText}_`,
      `💢 ${failCost(next.room)}`,
      ...(failEffect ? applyEffect(next, failEffect, source) : []),
    ],
  };
  openDoors(next, source, !failEffect, config);
  return next;
};

export const buyOffer = (
  state: DungeonState,
  index: number,
  source: RoomSource = { pool: [] },
): DungeonState => {
  const next = begin(state, "shop");
  const offer = next.room.offers[index];

  if (!offer || offer.sold) refuse("That's already gone from the shelf.");
  if (
    offer.effect.kind === "redraw" &&
    offer.effect.pick === "resting" &&
    !(source.hand ?? []).some((card) => cooldownLeft(next, card.instanceId) > 0)
  ) {
    refuse("None of your cards are resting, so there's nothing to swap.");
  }
  if (next.geld < offer.price) {
    refuse(
      `${offer.name} costs ${offer.price} geld and you have ${next.geld}.`,
    );
  }

  next.geld -= offer.price;
  next.stats.geldSpent += offer.price;
  offer.sold = true;
  const lines = applyEffect(next, offer.effect, source);
  next.recap = {
    lines: [
      `Bought **${offer.name}** for ${offer.price} geld — ${offer.blurb}.`,
      ...lines,
    ],
  };
  return next;
};

export const leaveShop = (
  state: DungeonState,
  source: RoomSource,
  config: DungeonConfig = DUNGEON,
): DungeonState => {
  const next = begin(state, "shop");
  next.recap = null;
  openDoors(next, source, false, config);
  return next;
};

/**
 * Deals replacements for the cards a move sent back to the deck, from the deck
 * cards not already in the hand. Each new card takes its old card's place, so
 * the hand's buttons keep their order. A deck with too few cards left swaps
 * as many as it can.
 */
export const redealHand = (
  hand: string[],
  outgoing: string[],
  deckIds: string[],
  random: () => number = Math.random,
): { hand: string[]; swapped: { from: string; to: string }[] } => {
  const held = new Set(hand);
  const spare = deckIds.filter((id) => !held.has(id));
  const swapped: { from: string; to: string }[] = [];
  const next = [...hand];

  for (const from of outgoing) {
    const slot = next.indexOf(from);
    if (slot < 0 || spare.length === 0) continue;
    const [to] = spare.splice(
      Math.min(spare.length - 1, Math.floor(random() * spare.length)),
      1,
    );
    next[slot] = to;
    swapped.push({ from, to });
  }
  return { hand: next, swapped };
};

/** Steps through a door into the next room, one room older. */
export const chooseDoor = (
  state: DungeonState,
  index: number,
): DungeonState => {
  if (state.scene) refuse("Finish the scene first.");
  if (state.phase !== "doors") refuse("There are no doors to pick yet.");
  const room = state.doors[index];
  if (!room) refuse("That door isn't there.");

  const next = structuredClone(state);
  next.step += 1;
  next.depth += 1;
  next.room = room;
  next.path.push({
    room: tagOf(room),
    ...(state.doors.length > 1
      ? { skipped: tagOf(state.doors[index === 0 ? 1 : 0]) }
      : {}),
  });
  next.doors = [];
  next.phase = "room";
  next.recap = null;
  next.buffs = next.buffs.flatMap((buff) =>
    buff.rooms === null
      ? [buff]
      : buff.rooms > 1
        ? [{ ...buff, rooms: buff.rooms - 1 }]
        : [],
  );
  return next;
};

/**
 * A guest takes over the room the run just walked into: `card` stands in for
 * whoever was there, as strong as any boss at this depth, and its scene plays
 * first. One the run has already slipped past knows it's a rematch.
 */
export const takeOver = (
  state: DungeonState,
  card: BattleCard,
  source: RoomSource,
  config: DungeonConfig = DUNGEON,
): DungeonState => {
  const next = structuredClone(state);
  const { preview: _, ...fight } = generateFight(
    next.depth,
    "boss",
    source,
    [],
    config,
    card,
  );
  next.room = {
    ...fight,
    // Under its own name: it's here as itself.
    enemy: { ...fight.enemy, name: card.name },
    guest: card.definitionId,
  };
  const node = next.path.at(-1);
  if (node) node.room = tagOf(next.room);
  const part = state.rival === card.definitionId ? "rematch" : "intro";
  next.rival = card.definitionId;
  next.scene = { card: card.definitionId, part, at: 0 };
  return next;
};

/** Moves a scene of `length` lines on by one, or to its end. */
export const advanceScene = (
  state: DungeonState,
  length: number,
  skip = false,
): DungeonState => {
  if (!state.scene) refuse("There's no scene playing.");
  const next = structuredClone(state);
  next.step += 1;
  const at = state.scene!.at + 1;
  if (skip || at >= length) delete next.scene;
  else next.scene = { ...state.scene!, at };
  return next;
};

/* -------------------------------------------------------------------------- */
/* Doors, as the player sees them                                             */
/* -------------------------------------------------------------------------- */

const TYPE_LABEL: Record<CardType, string> = {
  power: "Power",
  wit: "Wit",
  heart: "Heart",
};

/** What a door gives away about the room behind it - the kind, never the detail. */
export const doorHint = (room: Room): string => {
  if (room.kind === "shop") return "Shop";
  if (room.kind === "event") return "Event";
  const type = `${TYPE_LABEL[room.enemy.type]} room`;
  // A sneak peek says so, or a player could walk past the one door it's behind.
  if (room.preview) return `${type} · 👀 sneak peek`;
  return room.tier === "boss"
    ? `Boss · ${type}`
    : room.tier === "elite"
      ? `Elite ${type}`
      : type;
};

/* -------------------------------------------------------------------------- */
/* Payout                                                                     */
/* -------------------------------------------------------------------------- */

export type DungeonPayout = {
  /** Geld the run was holding when it ended. */
  geld: number;
  /** Geld that counted - less than `geld` after a fall. */
  kept: number;
  /** Finicoin paid. */
  coin: number;
};

export const coinFor = (
  geld: number,
  config: DungeonConfig = DUNGEON,
): number => Math.floor(Math.max(0, geld) * config.coinPerGeld);

/** Walking out keeps everything; falling in a fight keeps `fallenKeep` of it. */
export const payoutFor = (
  geld: number,
  fell: boolean,
  config: DungeonConfig = DUNGEON,
): DungeonPayout => {
  const kept = fell ? Math.floor(geld * config.fallenKeep) : geld;
  return { geld, kept, coin: coinFor(kept, config) };
};

/** What a finished run paid. Stored on the run, so it is only ever paid once. */
export type DungeonReward = (
  ({ kind: "coin" } & DungeonPayout & { amount: number }) | { kind: "none" }
) & {
  /** Boss drops, already in the player's collection. */
  cards?: BattleCard[];
  /** Dungeon items granted on a walk-out, by catalogue key. */
  items?: string[];
  /** Dungeon items the run was carrying when it fell, and lost. */
  lostItems?: string[];
};
