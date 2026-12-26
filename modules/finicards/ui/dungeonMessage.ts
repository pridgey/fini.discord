import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  type MediaGalleryItemBuilder,
} from "discord.js";
import type { V2DungeonRunState } from "../../../types/PocketbaseTablesV2";
import type { DungeonAction } from "../dungeonStore";
import {
  DUNGEON_CLASH_FILE,
  DUNGEON_SCENE_FILE,
  DUNGEON_SUMMARY_FILE,
  VISUAL_NOVEL_FILE,
  cardImageName,
  renderCardImage,
  renderDungeonClash,
  renderDungeonScene,
  renderDungeonSummary,
  renderHandStrip,
  renderVisualNovel,
} from "../cardArt";
import {
  DUNGEON,
  DUNGEON_SIDE,
  PLAYER_SIDE,
  buffedCard,
  coinFor,
  cooldownLeft,
  describeEffect,
  doorHint,
  doorSight,
  eventChance,
  modsOf,
  nextLeg,
  nextSlot,
  sameTonic,
  tonicName,
  tonicStock,
  weakenedEnemy,
  type DungeonReward,
  type FightResult,
  type Buff,
  type DungeonState,
  type Mods,
  type Room,
  type Tonic,
} from "../dungeon";
import { cardLabel } from "../lineupPicker";
import { guestDue, sceneLines } from "../holiday";
import { itemByKey } from "../items";
import { CARD_EMOJI, TYPE_EMOJI } from "../rules";
import type { BattleCard, Side } from "../types";
import { enemyAbilityLines } from "./enemyAbility";
import { handAbilityLines } from "./handAbility";
import { namedNote, roundBlock } from "./resultMessage";
import {
  DRAW_ACCENT,
  NEUTRAL_ACCENT,
  SIDE_ACCENT,
  TYPE_ACCENT,
  TYPE_NAME,
  WHEEL_HINT,
  activeKeyword,
  cardLine,
  keywordLegend,
} from "./theme";

/**
 * The run's item dropdown: every consumable the player spends by hand, in
 * one place - a coffee for each resting card, and in a fight the tonics.
 * `v2_duse:<run>:<step>`.
 */
export const DUNGEON_USE = "v2_duse";

/** A dropdown value: "w3" wakes hand card 3, "t:power:2" readies a tonic, "t:none" puts it back. */
const useValue = (
  choice: { wake: number } | { tonic: Tonic | null },
): string =>
  "wake" in choice
    ? `w${choice.wake}`
    : choice.tonic
      ? `t:${choice.tonic.stat}:${choice.tonic.size}`
      : "t:none";

/** Reads a dropdown value back as a click, or null if it doesn't parse. */
export const parseUseChoice = (raw: string): DungeonAction | null => {
  if (/^w\d+$/.test(raw)) {
    return { kind: "wake", handIndex: Number.parseInt(raw.slice(1), 10) };
  }
  const [kind, stat, size] = raw.split(":");
  if (kind !== "t") return null;
  if (stat === "none" && size === undefined)
    return { kind: "tonic", tonic: null };
  const parsed = Number(size);
  if (!["power", "wit", "heart"].includes(stat)) return null;
  if (parsed !== 1 && parsed !== 2 && parsed !== 3) return null;
  return {
    kind: "tonic",
    tonic: { stat: stat as Tonic["stat"], size: parsed },
  };
};

/**
 * A dungeon run, as one message that is edited in place on every click.
 *
 * While the run is live it is three blocks: where the run stands (geld, buffs
 * and what the last click did), the one room the player is in - or the doors
 * out of it - and the hand. The room is a single scene image, because it is the
 * only room there is to look at; the hand is a strip image for the reason the
 * reveal's hands are, with the cards on cooldown dimmed in place so the player
 * can see what is coming back and when.
 *
 * Once the run ends the room, the hand and the buttons go and a single block is
 * left: how far it got and what it paid.
 */

export type DungeonMessageInput = {
  runId: string;
  userId: string;
  playerName: string;
  state: V2DungeonRunState;
  entryFee: number;
  progress: DungeonState;
  /** The dealt hand, each card with its index into it. Printed stats. */
  hand: { card: BattleCard; index: number }[];
  /** What the run paid, once it has ended. */
  reward?: DungeonReward | null;
  /**
   * The tutorial's buttons: its own ids, and only the move being taught
   * switched on. Left out, every button belongs to the run.
   */
  controls?: {
    id: (action: string) => string;
    enabled: (action: string) => boolean;
  };
};

export type BuiltDungeonMessage = {
  components: ContainerBuilder[];
  files: AttachmentBuilder[];
  flags: [MessageFlags.IsComponentsV2];
};

export type DungeonImages = {
  scene: Buffer | null;
  hand: Buffer | null;
  /** The line of a guest's scene that's playing, in place of the room. */
  story?: Buffer | null;
  /** The fight the last click played, art and all. Null shows it as text. */
  clash?: Buffer | null;
  /** The run's numbers and path. Finished runs only. */
  summary?: Buffer | null;
  /** One per boss drop, in `reward.cards` order. Finished runs only. */
  cards?: (Buffer | null)[];
};

/* A fixed name: a colliding or truncated one breaks `attachment://`. */
const HAND_FILE = "dungeon-hand.png";
/** Discord refuses a message with more files than this. */
const MAX_ATTACHMENTS = 10;

/* Twice the cards per row, so more pixels to keep each one sharp. */
const DUNGEON_HAND_WIDTH = 1800;

const DUNGEON_NAME = "The dungeon";
const SHOP_ACCENT = 0xffd166;
const EVENT_ACCENT = 0xb18cff;
const STORY_ACCENT = 0xd64545;

const plural = (count: number, word: string, many = `${word}s`): string =>
  `${count} ${count === 1 ? word : many}`;

/** "Play a card to fight. It then rests for 2 rooms." */
const restLine = (rooms: number): string =>
  rooms > 0
    ? `-# Play a card to fight. It then rests for ${plural(rooms, "room")}.`
    : "-# Play a card to fight. It's ready again straight after.";

/** The hand as it plays right now: buffs applied, cooldowns counted. */
const handView = (input: DungeonMessageInput) => {
  const mods = modsOf(input.progress);
  return input.hand.map(({ card, index }) => ({
    index,
    raw: card,
    card: buffedCard(card, mods),
    cooldown: cooldownLeft(input.progress, card.instanceId),
  }));
};

/**
 * How the last click's fight went, read off where the run is now: a fall ends
 * the run; otherwise a loss that left it going broke a ward.
 */
const fightResultOf = (
  input: DungeonMessageInput,
  winner: Side | "draw",
): FightResult =>
  input.state === "failed"
    ? "fell"
    : winner === PLAYER_SIDE
      ? "won"
      : winner === "draw"
        ? "stalemate"
        : "warded";

/** The last click's fight as an image, when it was one and it's still news. */
const renderClash = async (
  input: DungeonMessageInput,
): Promise<Buffer | null> => {
  const round = input.progress.recap?.round;
  // A walk out has nothing to explain, and the fight before it reads as live.
  if (!round || input.state === "retreated") return null;
  const { room, depth } = input.progress;
  return renderDungeonClash({
    round,
    result: input.progress.recap?.result ?? fightResultOf(input, round.winner),
    depth,
    tier: room.kind === "fight" ? room.tier : "normal",
    playerName: input.playerName,
    playerSide: PLAYER_SIDE,
    traveler: input.progress.recap?.traveler,
  });
};

/**
 * The line of a guest's scene the run is on. Null when none is playing - or
 * its script is gone, so a run can't be left waiting on a scene with no lines.
 */
const storyOf = (progress: DungeonState) => {
  const { scene, room } = progress;
  if (!scene) return null;
  const lines = sceneLines(scene.card, scene.part, progress.depth);
  const line = lines[scene.at];
  return {
    line: line ?? { who: null, text: "The room goes quiet." },
    at: scene.at,
    of: Math.max(lines.length, 1),
    part: scene.part,
    // Its card is the enemy it's standing in the room as, beaten or not.
    card: room.kind === "fight" ? room.enemy : null,
  };
};

/** Whether the last click is still news: past a scene's first line it isn't. */
const recapShown = (progress: DungeonState): boolean =>
  !progress.scene || progress.scene.at === 0;

/** Renders whatever images the run's current state shows. */
export const buildDungeonMessage = async (
  input: DungeonMessageInput,
): Promise<BuiltDungeonMessage> => {
  if (input.state !== "active") {
    const [summary, clash] = await Promise.all([
      renderDungeonSummary({
        progress: input.progress,
        fell: input.state === "failed",
        coin: input.reward?.kind === "coin" ? input.reward.amount : 0,
        hand: input.hand.map((entry) => entry.card),
      }),
      renderClash(input),
    ]);
    // A message carries ten attachments, the summary and the last fight among
    // them; a run that beat more bosses than that shows the first drops and
    // lists the rest.
    const shown = MAX_ATTACHMENTS - (summary ? 1 : 0) - (clash ? 1 : 0);
    return composeDungeonMessage(input, {
      scene: null,
      hand: null,
      clash,
      summary,
      cards: await Promise.all(
        (input.reward?.cards ?? [])
          .slice(0, shown)
          .map((card) => renderCardImage(card)),
      ),
    });
  }

  const story = storyOf(input.progress);
  if (story) {
    const [clash, image] = await Promise.all([
      recapShown(input.progress) ? renderClash(input) : null,
      story.card ? renderVisualNovel({ ...story, card: story.card }) : null,
    ]);
    return composeDungeonMessage(input, {
      scene: null,
      hand: null,
      clash,
      story: image,
    });
  }

  const hand = handView(input);
  const [clash, scene, strip] = await Promise.all([
    renderClash(input),
    renderDungeonScene(input.progress),
    renderHandStrip(
      hand.map((entry) => entry.card),
      {
        cooldowns: hand.map((entry) => entry.cooldown),
        // Two across, so the hand is half as tall under the room's scene.
        columns: 2,
        width: DUNGEON_HAND_WIDTH,
      },
    ),
  ]);

  return composeDungeonMessage(input, { scene, hand: strip, clash });
};

const lootLine = (progress: DungeonState): string | null => {
  const gifts = progress.gifts?.length ?? 0;
  if (progress.loot.length === 0 && gifts === 0) return null;
  const fullArts = progress.loot.filter(
    (rarity) => rarity === "full_art",
  ).length;
  const uncommons = progress.loot.length - fullArts;
  return `${CARD_EMOJI} ${[
    ...(gifts > 0 ? ["🎁 a Christmas card"] : []),
    ...(uncommons > 0 ? [`${uncommons} uncommon`] : []),
    ...(fullArts > 0 ? [`${fullArts} full-art`] : []),
  ].join(" + ")} banked`;
};

/** "**4-Star Dragon Ball**, **Four-Leaf Clover**" */
const itemNames = (keys: string[]): string =>
  keys.map((key) => `**${itemByKey(key)?.name ?? key}**`).join(", ");

/** What the run carries, while it goes on: kept only on a walk out. */
const carriedLine = (progress: DungeonState): string | null =>
  progress.items?.length
    ? `🎒 Carrying ${itemNames(progress.items)}: yours only if you walk out`
    : null;

/** "Walk out with 6 fc and an item", "Walk out with 2 items", "Walk out with nothing". */
const walkOutLabel = (coin: number, items: number): string => {
  const parts = [
    ...(coin > 0 ? [`${coin} fc`] : []),
    ...(items > 0 ? [items === 1 ? "an item" : `${items} items`] : []),
  ];
  return `Walk out with ${parts.length ? parts.join(" and ") : "nothing"}`;
};

const rewardLine = (
  reward: DungeonReward | null | undefined,
  state: V2DungeonRunState,
): string => {
  if (reward?.kind !== "coin") {
    return "Not enough geld to be worth a coin, so no Finicoin comes back.";
  }
  const lost =
    state === "failed"
      ? ` You fell, so only ${reward.kept} of it made it out.`
      : "";
  return `🪙 **${reward.geld} geld** carried.${lost} It converts to **${reward.amount} fc**.`;
};

/**
 * The groups buffs are shown in, by what they change. A buff that changes
 * things in two groups shows in both.
 */
const BUFF_GROUPS: { icon: string; label: string; keys: (keyof Mods)[] }[] = [
  { icon: "💪", label: "Your cards", keys: ["power", "wit", "heart", "type"] },
  { icon: "🧿", label: "Enemies", keys: ["enemy"] },
  { icon: "🪙", label: "Geld", keys: ["geld"] },
  { icon: "🎲", label: "Events", keys: ["roll"] },
  { icon: "⏱️", label: "Rest", keys: ["cooldown"] },
  { icon: "🗺️", label: "Doors", keys: ["scout", "fog"] },
];

/** One kind of change, as a few words: "+2 Power", "enemies −1". */
const modText = (key: keyof Mods, amount: number): string => {
  switch (key) {
    case "power":
    case "wit":
    case "heart":
      return `+${amount} ${TYPE_NAME[key]}`;
    case "type":
      return `+${amount} type stat`;
    case "enemy":
      return `−${amount} all stats`;
    case "geld":
      return `+${amount}% from fights`;
    case "roll":
      return `+${amount} to rolls`;
    case "cooldown":
      return amount < 0
        ? `${plural(-amount, "room")} shorter`
        : `${plural(amount, "room")} longer`;
    case "scout":
      return "enemies shown";
    case "fog":
      return "hidden";
    default:
      return "";
  }
};

/** What a buff changes within one group, joined: "+2 Power, +1 Heart". */
const groupText = (mods: Partial<Mods>, keys: (keyof Mods)[]): string =>
  keys
    .filter((key) => (mods[key] ?? 0) !== 0)
    .map((key) => modText(key, mods[key] ?? 0))
    .join(", ");

const roomsLeft = (buff: Buff): string =>
  buff.rooms === null
    ? ""
    : buff.mods.scout || buff.mods.fog
      ? plural(buff.rooms, "door choice")
      : plural(buff.rooms, "room");

/**
 * The run's buffs, a line per group: what the for-the-run buffs add up to,
 * then each timed one with how long it has left. Copies of a buff are one
 * entry - three Whetstones are "+3 Power", two of the same War Paint "×2".
 */
export const buffLines = (buffs: Buff[]): string[] =>
  BUFF_GROUPS.flatMap(({ icon, label, keys }) => {
    const touches = (buff: Buff) =>
      keys.some((key) => (buff.mods[key] ?? 0) !== 0);
    const lasting = buffs.filter(
      (buff) => buff.rooms === null && touches(buff),
    );
    const timed = buffs.filter((buff) => buff.rooms !== null && touches(buff));
    if (lasting.length === 0 && timed.length === 0) return [];

    const total: Partial<Mods> = {};
    for (const buff of lasting) {
      for (const key of keys)
        total[key] = (total[key] ?? 0) + (buff.mods[key] ?? 0);
    }

    const merged = new Map<string, { buff: Buff; count: number }>();
    for (const buff of timed) {
      const id = `${buff.name}|${buff.rooms}|${JSON.stringify(buff.mods)}`;
      const entry = merged.get(id);
      if (entry) entry.count++;
      else merged.set(id, { buff, count: 1 });
    }

    const parts = [
      ...(lasting.length > 0 ? [groupText(total, keys)] : []),
      ...[...merged.values()].map(
        ({ buff, count }) =>
          `${buff.name}${count > 1 ? ` ×${count}` : ""}: ${groupText(
            Object.fromEntries(
              keys.map((key) => [key, (buff.mods[key] ?? 0) * count]),
            ),
            keys,
          )} _(${roomsLeft(buff)})_`,
      ),
    ];
    return [`-# ${icon} ${label}: ${parts.join(" · ")}`];
  });

/** Wards, loaded dice and coffee: the run's charges, on a line of their own. */
const chargeLine = (progress: DungeonState): string | null => {
  const charges = [
    ...(progress.wards > 0 ? [`🛡️ ${plural(progress.wards, "ward")}`] : []),
    ...((progress.rerolls ?? 0) > 0
      ? [`🎲 ${plural(progress.rerolls ?? 0, "loaded die", "loaded dice")}`]
      : []),
    ...((progress.coffee ?? 0) > 0
      ? [`☕ ${plural(progress.coffee ?? 0, "coffee")}`]
      : []),
    ...((progress.secondWinds ?? 0) > 0
      ? [`💨 ${plural(progress.secondWinds ?? 0, "second wind")}`]
      : []),
    ...((progress.bounties ?? 0) > 0
      ? [`📜 ${plural(progress.bounties ?? 0, "bounty", "bounties")}`]
      : []),
    ...((progress.echoes ?? 0) > 0
      ? [`🔔 ${plural(progress.echoes ?? 0, "echo", "echoes")}`]
      : []),
    ...((progress.allies ?? 0) > 0
      ? [`🤜 ${plural(progress.allies ?? 0, "ally", "allies")}`]
      : []),
    ...(progress.brooch ? ["💠 traveler's brooch"] : []),
    ...((progress.tonics?.length ?? 0) > 0
      ? [`🧪 ${plural(progress.tonics?.length ?? 0, "tonic")}`]
      : []),
  ];
  return charges.length > 0 ? charges.join(" · ") : null;
};

const roomTitle = (room: Room, depth: number): string => {
  switch (room.kind) {
    case "shop":
      return `### 🛒 Room ${depth} — The shop`;
    case "event":
      return `### ❓ Room ${depth} — ${room.title}`;
    case "fight":
      return `### ${room.tier === "boss" ? "👑" : "⚔️"} Room ${depth} — ${
        room.tier === "boss"
          ? "Boss · "
          : room.tier === "elite"
            ? "Elite · "
            : ""
      }${room.enemy.name}`;
  }
};

const roomAccent = (room: Room): number =>
  room.kind === "shop"
    ? SHOP_ACCENT
    : room.kind === "event"
      ? EVENT_ACCENT
      : TYPE_ACCENT[room.enemy.type];

/** A door's hint as the player can see it: nothing at all through fog. */
const doorText = (room: Room, sight: ReturnType<typeof doorSight>): string =>
  sight === "fogged" ? "???" : doorHint(room);

const doorIcon = (room: Room, sight: ReturnType<typeof doorSight>): string =>
  sight === "fogged" ? "🌫️" : doorEmoji(room);

/** What a map shows behind a door: the enemy itself. */
const scoutLine = (room: Room, index: number): string =>
  room.kind === "fight"
    ? `🗺️ Door ${index + 1}: ${cardLine(room.enemy)}${room.enemy.keyword ? ` · _${activeKeyword(room.enemy)?.name ?? ""}_` : ""}`
    : `🗺️ Door ${index + 1}: ${doorHint(room)}`;

const doorEmoji = (room: Room): string =>
  room.kind === "shop"
    ? "🛒"
    : room.kind === "event"
      ? "❓"
      : room.tier === "boss"
        ? "👑"
        : TYPE_EMOJI[room.enemy.type];

/**
 * Builds the message from already-rendered images. A null image falls back to
 * text that carries the same numbers.
 */
export const composeDungeonMessage = (
  input: DungeonMessageInput,
  images: DungeonImages,
): BuiltDungeonMessage => {
  const { progress, state, runId } = input;
  const { room, depth, phase } = progress;
  const names: Record<Side, string> = {
    [PLAYER_SIDE]: input.playerName,
    [DUNGEON_SIDE]: DUNGEON_NAME,
  } as Record<Side, string>;

  const headline =
    state === "active"
      ? `## 🏰 Dungeon — room ${depth}`
      : state === "failed"
        ? `## 💀 Fell in room ${depth}`
        : `## 🚪 Walked out of room ${depth}`;

  const accent =
    state === "active"
      ? NEUTRAL_ACCENT
      : state === "failed"
        ? SIDE_ACCENT[DUNGEON_SIDE]
        : DRAW_ACCENT;

  const loot = lootLine(progress);
  const status =
    state === "active"
      ? [
          `🪙 **${progress.geld} geld** (${coinFor(progress.geld)} fc if you walk out)`,
          ...(loot ? [loot] : []),
        ]
      : [
          input.entryFee > 0 ? `${input.entryFee} fc entry` : "free entry",
          `${plural(progress.fightsWon, "fight")} won`,
        ];

  const charges = state === "active" ? chargeLine(progress) : null;
  const buffs = state === "active" ? buffLines(progress.buffs) : [];
  const header = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents((text) =>
      text.setContent(
        [
          headline,
          [`<@${input.userId}>`, ...status].join(" · "),
          ...(state === "active" && carriedLine(progress)
            ? [carriedLine(progress)!]
            : []),
          ...(charges ? [charges] : []),
          ...buffs,
        ].join("\n"),
      ),
    );

  // What the last click did. A fall keeps the fight that ended the run; a walk
  // out has nothing to explain, and a fight from before it reads as live.
  // The fight is the image when there is one, with what keywords did under
  // it; the text round is its fallback.
  const clashFiles: AttachmentBuilder[] = [];
  if (progress.recap && state !== "retreated" && recapShown(progress)) {
    const { round, lines } = progress.recap;
    if (round && images.clash)
      clashFiles.push(
        new AttachmentBuilder(images.clash, { name: DUNGEON_CLASH_FILE }),
      );
    header.addSeparatorComponents((separator) => separator);
    if (round && images.clash) {
      header.addMediaGalleryComponents((gallery) =>
        gallery.addItems((item) =>
          item
            .setURL(`attachment://${DUNGEON_CLASH_FILE}`)
            .setDescription(
              `${round[PLAYER_SIDE].card.name} against ${round[DUNGEON_SIDE].card.name}`,
            ),
        ),
      );
    }
    const text = [
      ...(round && !images.clash ? [roundBlock(round, names)] : []),
      ...(round && images.clash
        ? round.notes.map((note) => `-# ↳ ${namedNote(note, names)}`)
        : []),
      ...lines,
    ];
    if (text.length)
      header.addTextDisplayComponents((display) =>
        display.setContent(text.join("\n")),
      );
  }

  /* ---------------------------------------------------------- finished ---- */
  if (state !== "active") {
    header
      .addSeparatorComponents((separator) => separator)
      .addTextDisplayComponents((text) =>
        text.setContent(
          [
            rewardLine(input.reward, state),
            ...(input.reward?.cards ?? []).map(
              (card) =>
                `${progress.gifts?.includes(card.definitionId) ? "🎁 **Christmas card:**" : `${CARD_EMOJI} **Boss drop:**`} ${cardLine(card)} · \`${card.instanceId}\``,
            ),
            ...(input.reward?.items?.length
              ? [
                  `🎒 Into your satchel: ${itemNames(input.reward.items)} · see \`/finicard items\``,
                ]
              : []),
            ...(input.reward?.lostItems?.length
              ? [`🎒 Lost with the fall: ${itemNames(input.reward.lostItems)}`]
              : []),
          ].join("\n"),
        ),
      );

    const files: AttachmentBuilder[] = [...clashFiles];

    if (images.summary) {
      files.push(
        new AttachmentBuilder(images.summary, { name: DUNGEON_SUMMARY_FILE }),
      );
      header.addMediaGalleryComponents((gallery) =>
        gallery.addItems((item) =>
          item
            .setURL(`attachment://${DUNGEON_SUMMARY_FILE}`)
            .setDescription("Run summary"),
        ),
      );
    }

    const drops = (input.reward?.cards ?? []).flatMap((card, index) => {
      const image = images.cards?.[index];
      if (!image) return [];
      // Prefixed, so two copies of one card cannot share a filename.
      const name = `drop-${index}-${cardImageName(card)}`;
      files.push(new AttachmentBuilder(image, { name }));
      return [{ name, description: card.name }];
    });

    if (drops.length > 0) {
      header.addMediaGalleryComponents((gallery) =>
        gallery.addItems(
          ...drops.map(
            (drop) => (item: MediaGalleryItemBuilder) =>
              item
                .setURL(`attachment://${drop.name}`)
                .setDescription(drop.description),
          ),
        ),
      );
    }

    return {
      components: [header],
      files,
      flags: [MessageFlags.IsComponentsV2],
    };
  }

  /* ------------------------------------------------------------ active ---- */
  const files: AttachmentBuilder[] = [...clashFiles];
  const id = (action: string) =>
    input.controls?.id(action) ??
    `v2_dungeon:${runId}:${progress.step}:${action}`;
  const off = (action: string) =>
    !!input.controls && !input.controls.enabled(action);
  const mods = modsOf(progress);
  const hand = handView(input);
  const ready = hand.filter((entry) => entry.cooldown === 0);

  const gallery = (
    container: ContainerBuilder,
    image: Buffer | null,
    file: string,
    description: string,
    fallback: string[],
  ) => {
    if (image) {
      files.push(new AttachmentBuilder(image, { name: file }));
      container.addMediaGalleryComponents((media) =>
        media.addItems((item) =>
          item.setURL(`attachment://${file}`).setDescription(description),
        ),
      );
    } else if (fallback.length > 0) {
      container.addTextDisplayComponents((text) =>
        text.setContent(fallback.join("\n")),
      );
    }
  };

  /* Every button carries the step it was drawn for, so a click on an older
     copy of this message is refused instead of being played twice. */
  const buttonRows = (
    container: ContainerBuilder,
    buttons: ButtonBuilder[],
  ) => {
    for (let index = 0; index < buttons.length; index += 5) {
      container.addActionRowComponents(() =>
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          buttons.slice(index, index + 5),
        ),
      );
    }
  };

  /* ----------------------------------------------- a guest's scene, alone -- */
  const story = storyOf(progress);
  if (story) {
    const { line, at, of, part } = story;
    const said = line.who ? `**${line.who}:** ${line.text}` : `_${line.text}_`;
    const block = new ContainerBuilder().setAccentColor(STORY_ACCENT);
    gallery(
      block,
      images.story ?? null,
      VISUAL_NOVEL_FILE,
      line.who ? `${line.who}: ${line.text}` : line.text,
      [said],
    );
    const last = at + 1 >= of;
    buttonRows(block, [
      new ButtonBuilder()
        .setCustomId(id("next"))
        .setLabel(
          !last ? "Next" : part === "beaten" ? "Take the card" : "Fight!",
        )
        .setStyle(last ? ButtonStyle.Success : ButtonStyle.Primary),
      ...(last
        ? []
        : [
            new ButtonBuilder()
              .setCustomId(id("skip"))
              .setLabel("Skip")
              .setStyle(ButtonStyle.Secondary),
          ]),
    ]);
    return {
      components: [header, block],
      files,
      flags: [MessageFlags.IsComponentsV2],
    };
  }

  /* ------------------------------------------------- the room, or doors -- */
  const scene = new ContainerBuilder();

  if (phase === "doors") {
    const { doors } = progress;
    const sight = doorSight(progress);
    scene
      .setAccentColor(NEUTRAL_ACCENT)
      .addTextDisplayComponents((text) =>
        text.setContent(
          doors.length === 1
            ? `### 🚪 Room ${depth + 1} — only one way on`
            : `### 🚪 Room ${depth + 1} — choose a door`,
        ),
      );
    gallery(
      scene,
      images.scene,
      DUNGEON_SCENE_FILE,
      doors.map((door) => doorText(door, sight)).join(" or "),
      doors.map(
        (door, index) =>
          `**${index + 1}** · ${doorIcon(door, sight)} ${doorText(door, sight)}`,
      ),
    );
    scene.addTextDisplayComponents((text) =>
      text.setContent(
        sight === "fogged"
          ? "🌫️ The fog is too thick to see what's behind either door. Pick one and hope."
          : [
              ...(progress.rival && guestDue(progress)
                ? [
                    "🎄 Your Christmas guest isn't done with you: they'll be waiting at the next boss.",
                  ]
                : []),
              ...(sight === "scouted" ? doors.map(scoutLine) : []),
              "-# A door only tells you what kind of room is behind it.\n-# Every room you enter brings your resting cards one room closer.",
            ].join("\n"),
      ),
    );
    buttonRows(
      scene,
      doors.map((door, index) =>
        new ButtonBuilder()
          .setCustomId(id(`d${index}`))
          .setLabel(`${index + 1} · ${doorText(door, sight)}`)
          .setEmoji(doorIcon(door, sight))
          .setStyle(ButtonStyle.Primary)
          .setDisabled(off(`d${index}`)),
      ),
    );
  } else {
    scene
      .setAccentColor(roomAccent(room))
      .addTextDisplayComponents((text) =>
        text.setContent(roomTitle(room, depth)),
      );

    if (room.kind === "fight") {
      gallery(scene, images.scene, DUNGEON_SCENE_FILE, room.enemy.name, [
        cardLine(room.enemy),
        `🪙 ${room.geld} geld for the win`,
      ]);
      scene.addTextDisplayComponents((text) =>
        text.setContent(
          // Sections a blank line apart: the enemy and its ability, which
          // slot this fight is, then how to play it.
          [
            [
              ...(room.preview
                ? [
                    `👀 **A sneak peek** — ${room.enemy.name.replace(/^Sudden /, "")} is from ${room.enemy.set ? `Set ${room.enemy.set}` : "a set"}, which isn't out yet.`,
                  ]
                : []),
              ...(room.guest
                ? [
                    `🎄 **${room.enemy.name} has taken over this floor.** Win the fight and this Christmas card is yours.`,
                  ]
                : []),
              ...enemyAbilityLines(progress, weakenedEnemy(room.enemy, mods)),
            ],
            [
              `-# For abilities this is **slot ${nextSlot(progress)} of ${DUNGEON.legLength}**.`,
              `-# This is **leg ${nextLeg(progress)}**.`,
            ],
            [restLine(DUNGEON.cooldownRooms + mods.cooldown), WHEEL_HINT],
          ]
            .filter((section) => section.length > 0)
            .map((section) => section.join("\n"))
            .join("\n\n"),
        ),
      );
    }

    if (room.kind === "event") {
      gallery(scene, images.scene, DUNGEON_SCENE_FILE, room.title, [room.text]);
      scene.addTextDisplayComponents((text) =>
        text.setContent(
          [
            `Play a card: its **${TYPE_NAME[room.stat]}** + 🎲 d${DUNGEON.event.die} has to reach **${room.target}**.`,
            `-# Pass: ${describeEffect(room.reward)}. Fail: ${room.failEffect ? describeEffect(room.failEffect) : "only one door to choose from next"}. The card rests either way.`,
          ].join("\n"),
        ),
      );
    }

    if (room.kind === "shop") {
      gallery(
        scene,
        images.scene,
        DUNGEON_SCENE_FILE,
        "The shop",
        room.offers.map(
          (offer, index) =>
            `**${index + 1}** · ${offer.sold ? "~~" : ""}**${offer.name}** — ${offer.blurb} · 🪙 ${offer.price}${offer.sold ? "~~ sold" : ""}`,
        ),
      );
      scene.addTextDisplayComponents((text) =>
        text.setContent(
          room.offers.some((offer) => offer.effect.kind === "item")
            ? `-# Geld only spends here. Wares last for this run; an item is yours to keep if you walk out. You have 🪙 **${progress.geld}**.`
            : `-# Geld only spends here, and what you buy lasts for this run. You have 🪙 **${progress.geld}**.`,
        ),
      );
      buttonRows(scene, [
        ...room.offers.map((offer, index) =>
          new ButtonBuilder()
            .setCustomId(id(`b${index}`))
            .setLabel(
              offer.sold
                ? `${offer.name} — sold`
                : `${offer.name} — ${offer.price} geld`,
            )
            .setStyle(ButtonStyle.Success)
            .setDisabled(
              offer.sold || offer.price > progress.geld || off(`b${index}`),
            ),
        ),
        new ButtonBuilder()
          .setCustomId(id("leave"))
          .setLabel("Leave the shop")
          .setStyle(ButtonStyle.Primary)
          .setDisabled(off("leave")),
      ]);
    }
  }

  /* ---------------------------------------------------------- the hand -- */
  const playing = phase === "room" && room.kind !== "shop";
  const handBlock = new ContainerBuilder()
    .setAccentColor(SIDE_ACCENT[PLAYER_SIDE])
    .addTextDisplayComponents((text) =>
      text.setContent(
        !playing
          ? "### Your hand"
          : ready.length === 0
            ? "### Your hand — every card is resting"
            : room.kind === "event"
              ? "### Your hand — play a card at the event"
              : "### Your hand — play a card into the fight",
      ),
    );

  gallery(
    handBlock,
    images.hand,
    HAND_FILE,
    "Your hand",
    hand.map(
      (entry) =>
        `${cardLine(entry.card)}${entry.cooldown > 0 ? ` · ⏳ ready in ${plural(entry.cooldown, "room")}` : ""}`,
    ),
  );

  // In a fight, each ability also says what it will do in this one.
  const legend =
    playing && room.kind === "fight"
      ? handAbilityLines(
          progress,
          hand.map((entry) => entry.card),
          ready.map((entry) => entry.card),
        )
      : keywordLegend(hand.map((entry) => entry.card));
  if (legend.length > 0) {
    handBlock.addTextDisplayComponents((text) =>
      text.setContent(legend.join("\n")),
    );
  }

  if (playing) {
    buttonRows(
      handBlock,
      ready.map((entry) => {
        const label =
          room.kind === "event"
            ? `${cardLabel(entry.card).slice(0, 70)} · ${Math.round(eventChance(room, entry.raw, mods) * 100)}%`
            : cardLabel(entry.card);
        return new ButtonBuilder()
          .setCustomId(id(`c${entry.index}`))
          .setLabel(label)
          .setEmoji(TYPE_EMOJI[entry.card.type])
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(off(`c${entry.index}`));
      }),
    );
  }

  /* Items used by hand, in one dropdown rather than a button each: a coffee
     wakes any resting card, in any room and at the doors; in a fight a tonic
     can be readied for the next card played, one a fight. Not in the
     tutorial, whose controls are scripted. */
  const stock = tonicStock(progress);
  const inFight = playing && room.kind === "fight" && stock.length > 0;
  const drunk = progress.tonicRoom === depth;
  const primed = progress.primed;
  const wakes =
    (progress.coffee ?? 0) > 0
      ? hand.filter((entry) => entry.cooldown > 0)
      : [];
  const uses = [
    ...wakes.map((entry) => ({
      label: `Wake ${entry.card.name}`.slice(0, 100),
      description: "Drink a strong coffee: this card is ready now",
      value: useValue({ wake: entry.index }),
      emoji: "☕",
    })),
    ...(inFight && !drunk
      ? [
          ...stock.map(({ tonic, count }) => ({
            label: `Ready a ${tonicName(tonic)}${count > 1 ? ` (×${count})` : ""}`,
            description: "The next card you play drinks it, for this fight",
            value: useValue({ tonic }),
            emoji: TYPE_EMOJI[tonic.stat],
            default: !!primed && sameTonic(primed, tonic),
          })),
          ...(primed
            ? [
                {
                  label: `Put the ${tonicName(primed)} back`,
                  description: "Play your next card without it",
                  value: useValue({ tonic: null }),
                  emoji: "↩️",
                },
              ]
            : []),
        ]
      : []),
  ];

  if (inFight && (drunk || primed)) {
    handBlock.addTextDisplayComponents((text) =>
      text.setContent(
        drunk
          ? "-# 🧪 You've had your tonic for this fight: one a fight."
          : `🧪 **${tonicName(primed!)}** is readied: the next card you play drinks it.`,
      ),
    );
  }
  if (uses.length > 0 && !input.controls) {
    handBlock.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${DUNGEON_USE}:${runId}:${progress.step}`)
          .setPlaceholder("Use an item…")
          .addOptions(uses.slice(0, 25)),
      ),
    );
  }

  const leaveWith = coinFor(progress.geld);
  buttonRows(handBlock, [
    ...(playing && room.kind === "event"
      ? [
          new ButtonBuilder()
            .setCustomId(id("leave"))
            .setLabel("Walk past (counts as failing)")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(off("leave")),
        ]
      : []),
    new ButtonBuilder()
      .setCustomId(id("retreat"))
      .setLabel(walkOutLabel(leaveWith, progress.items?.length ?? 0))
      .setStyle(ButtonStyle.Danger)
      .setDisabled(off("retreat")),
  ]);

  return {
    components: [header, scene, handBlock],
    files,
    flags: [MessageFlags.IsComponentsV2],
  };
};
