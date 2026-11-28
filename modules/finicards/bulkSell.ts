import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type {
  V2BattleRecord,
  V2DungeonRunRecord,
  V2UserCardRecord,
} from "../../types/PocketbaseTablesV2";
import { pb } from "../../utilities/pocketbase";
import { getPaginationContext } from "../../utilities/pagination/pagination";
import { addCoin } from "../finicoin";
import { getUserCollection, V2_USER_CARD } from "./cardStore";
import { getDecks } from "./decks";
import { sellToFini } from "./market";
import {
  heldSummary,
  planBulkSale,
  priceOf,
  type SaleContext,
  type SalePlan,
} from "./sellGuard";
import type { OwnedCard } from "./types";
import { BULK_SELL_NAMESPACE } from "./ui/bulkSellButton";

/**
 * Selling many cards to Fini at once.
 *
 * Two ways in, one sale:
 *   - "marked": every card marked To sell on the website (`/finicard sell-marked`);
 *   - a pagination context id: the cards a `/finicard collection` search found,
 *     from the Sell button under its pages.
 *
 * The player is shown what Fini would buy, for how much, and what's held back
 * and why (`sellGuard.ts`). Confirming plans the sale again from scratch and
 * goes ahead only if it comes out the same, so nothing is sold that wasn't on
 * the screen - a card favorited or added to a deck in the meantime is safe.
 */

export { BULK_SELL_NAMESPACE };
export const MARKED_SOURCE = "marked";

/** Copies dealt into a dungeon run or a battle that isn't over. */
export const cardsInPlay = async (
  userId: string,
  serverId: string,
): Promise<Set<string>> => {
  const [runs, battles] = await Promise.all([
    pb.collection<V2DungeonRunRecord>("v2_dungeon_run").getFullList({
      filter: pb.filter(
        "user_id = {:userId} && server_id = {:serverId} && state = 'active'",
        { userId, serverId },
      ),
      fields: "hand",
      requestKey: null,
    }),
    pb.collection<V2BattleRecord>("v2_battle").getFullList({
      filter: pb.filter(
        "server_id = {:serverId} && (state = 'awaiting_defender' || state = 'awaiting_lineups') && (challenger_id = {:userId} || defender_id = {:userId})",
        { userId, serverId },
      ),
      fields: "challenger_id,challenger_hand,defender_id,defender_hand",
      requestKey: null,
    }),
  ]);
  const ids = new Set<string>();
  for (const run of runs) for (const id of run.hand ?? []) ids.add(id);
  for (const battle of battles) {
    const hand =
      battle.challenger_id === userId
        ? battle.challenger_hand
        : battle.defender_hand;
    for (const id of hand ?? []) ids.add(id);
  }
  return ids;
};

export const loadSaleContext = async (
  userId: string,
  serverId: string,
): Promise<SaleContext> => {
  const [collection, decks, inPlay] = await Promise.all([
    getUserCollection(userId, serverId),
    getDecks(userId, serverId),
    cardsInPlay(userId, serverId),
  ]);
  return { collection, decks, inPlay };
};

export type SaleSource = {
  /** What the cards were picked by, for the message: "Marked to sell on the website". */
  label: string;
  picked: OwnedCard[];
};

/**
 * The copies a source picks out, or why it can't be used. Only ever the
 * seller's own copies on this server, whatever the source says.
 */
export const resolveSource = async (
  source: string,
  userId: string,
  context: SaleContext,
): Promise<SaleSource | string> => {
  if (source === MARKED_SOURCE) {
    return {
      label: "Marked To sell on the website",
      picked: context.collection.filter((copy) => copy.to_sell),
    };
  }

  const pages = await getPaginationContext(source);
  if (!pages || pages.user_id !== userId) {
    return "That collection has expired. Run `/finicard collection` again.";
  }
  const found = await pb
    .collection<V2UserCardRecord>(V2_USER_CARD)
    .getFullList({ filter: pages.filter, fields: "id", requestKey: null });
  const ids = new Set(found.map((row) => row.id ?? ""));
  return {
    label: pages.query || "Your collection",
    picked: context.collection.filter((copy) => ids.has(copy.id ?? "")),
  };
};

const fc = (amount: number) => `${amount.toLocaleString("en-US")} fc`;

/** "Goku ×3 · 6 fc" lines, biggest earners first, cut short past `limit`. */
export const saleLines = (sell: OwnedCard[], limit = 12): string[] => {
  const groups = [
    ...Map.groupBy(sell, (copy) => copy.definition.id ?? "").values(),
  ]
    .map((copies) => ({
      name: copies[0].definition.card_name,
      count: copies.length,
      total: copies.reduce((sum, copy) => sum + priceOf(copy), 0),
    }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const lines = groups
    .slice(0, limit)
    .map(
      (group) =>
        `- ${group.name}${group.count > 1 ? ` ×${group.count}` : ""} · ${fc(group.total)}`,
    );
  const rest = groups.slice(limit);
  if (rest.length > 0) {
    const copies = rest.reduce((sum, group) => sum + group.count, 0);
    lines.push(
      `- and ${copies} more card${copies === 1 ? "" : "s"} · ${fc(rest.reduce((sum, group) => sum + group.total, 0))}`,
    );
  }
  return lines;
};

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;

/** "1 spare copy", "7 last copies" */
const copies = (count: number, kind: string) =>
  `${count.toLocaleString("en-US")} ${kind} ${count === 1 ? "copy" : "copies"}`;

/** Most cards named one by one in a list before the rest are counted. */
const NAMED = 12;

/** "- Baby Ruby · 2 fc" for each last copy, then "and 3 more". */
const lastCopyLines = (copies: OwnedCard[]): string[] => {
  const sorted = [...copies].sort(
    (a, b) =>
      priceOf(b) - priceOf(a) ||
      a.definition.card_name.localeCompare(b.definition.card_name),
  );
  const lines = sorted
    .slice(0, NAMED)
    .map((copy) => `- ${copy.definition.card_name} · ${fc(priceOf(copy))}`);
  const rest = sorted.slice(NAMED);
  if (rest.length > 0) {
    lines.push(
      `- and ${plural(rest.length, "more card")} · ${fc(rest.reduce((sum, copy) => sum + priceOf(copy), 0))}`,
    );
  }
  return lines;
};

/** "Baby Ruby, Ruby Rose and 4 more" */
const nameList = (copies: OwnedCard[]): string => {
  const names = copies
    .map((copy) => copy.definition.card_name)
    .sort((a, b) => a.localeCompare(b));
  if (names.length <= NAMED) return names.join(", ");
  return `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`;
};

export type PlanView = {
  /** Show the sale with the last copies in it (after "Also sell last copies"). */
  includeLastCopies?: boolean;
  /** A line above it all, such as why it's being shown again. */
  note?: string;
};

/**
 * The confirmation: what sells, for how much, what's kept and why, with the
 * buttons for what can be done next: screens P1 to P6 of the bulk sale design.
 */
export const planMessage = (
  plan: SalePlan,
  source: SaleSource,
  ids: { source: string; userId: string },
  { includeLastCopies = false, note = "" }: PlanView = {},
) => {
  const id = (step: string) =>
    `${BULK_SELL_NAMESPACE}:${ids.source}:${ids.userId}:${step}`;
  const button = (step: string, label: string, style: ButtonStyle) =>
    new ButtonBuilder().setCustomId(id(step)).setLabel(label.slice(0, 80)).setStyle(style);
  const keep = button("cancel", "Keep them", ButtonStyle.Secondary);
  // A line left out is null; "" is a blank line between parts.
  const reply = (lines: (string | null)[], buttons: ButtonBuilder[] = []) => ({
    content: [note || null, `-# ${source.label}`, ...lines]
      .filter((line) => line !== null)
      .join("\n")
      .slice(0, 2000),
    components: buttons.length
      ? [new ActionRowBuilder<ButtonBuilder>().setComponents(buttons)]
      : [],
  });

  const last = plan.lastCopies;
  const kept = (heading: string) =>
    `**${heading}: ${plural(plan.held.length, "card")}** (${heldSummary(plan.held)}).`;
  const sellAlone = "To sell one of these anyway, use `/finicard sell` on its own.";

  // P2: the sale with the player's last copies in it.
  if (includeLastCopies && last.length > 0) {
    const spares = plan.sell.length - last.length;
    return reply(
      [
        `**Sell ${plural(plan.sell.length, "card")} to Fini for ${fc(plan.total)}, including your last copy of ${plural(last.length, "card")}?** They're gone for good.`,
        "",
        "You won't own these cards anymore:",
        ...lastCopyLines(last),
        "",
        spares > 0
          ? `Also selling ${copies(spares, "spare")} · ${fc(plan.total - plan.lastCopiesTotal)}.`
          : null,
        plan.held.length > 0 ? kept("Still kept") : null,
      ],
      [
        button("back", "Back", ButtonStyle.Secondary),
        button(
          `confirmall:${plan.fingerprint}`,
          `Sell ${plural(plan.sell.length, "card")}, including ${copies(last.length, "last")}`,
          ButtonStyle.Danger,
        ),
      ],
    );
  }

  // P6: nothing was picked at all.
  if (source.picked.length === 0) {
    return reply([
      ids.source === MARKED_SOURCE
        ? "Nothing is marked To sell. Mark cards on the website, one at a time or with Mark duplicates."
        : "There are no cards here to sell.",
    ]);
  }

  // P5: everything picked is protected.
  if (plan.sell.length === 0 && last.length === 0) {
    return reply([`None of these can be sold in bulk. ${kept("Kept")} ${sellAlone}`]);
  }

  // P4: the only cards that could go are last copies.
  if (plan.sell.length === 0) {
    return reply(
      [
        "**Nothing here sells without a last copy.** Each card that could go is the only one of it you own.",
        "",
        `Your last copies: ${nameList(last)} · ${fc(plan.lastCopiesTotal)} together.`,
        plan.held.length > 0 ? `${kept("Also kept")} ${sellAlone}` : null,
      ],
      [keep, button("all", "Sell last copies…", ButtonStyle.Secondary)],
    );
  }

  // P1 and P3: the sale, with the last copies kept.
  return reply(
    [
      `**Sell ${plural(plan.sell.length, "card")} to Fini for ${fc(plan.total)}?** They're gone for good.`,
      ...saleLines(plan.sell),
      last.length > 0 || plan.held.length > 0 ? "" : null,
      last.length > 0
        ? `**Keeping your last copy of ${plural(last.length, "card")}**, so you still own one of each.`
        : null,
      plan.held.length > 0
        ? `${kept(last.length > 0 ? "Also kept" : "Kept")} ${sellAlone}`
        : null,
    ],
    [
      keep,
      ...(last.length > 0
        ? [
            button(
              "all",
              `Also sell last copies (+${plural(last.length, "card")}, +${fc(plan.lastCopiesTotal)})`,
              ButtonStyle.Secondary,
            ),
          ]
        : []),
      button(
        `confirm:${plan.fingerprint}`,
        `Sell ${plural(plan.sell.length, "card")} for ${fc(plan.total)}`,
        ButtonStyle.Danger,
      ),
    ],
  );
};

/** One bulk sale at a time per player, so two quick presses can't both sell. */
const selling = new Set<string>();

export type SaleResult =
  | { status: "sold"; count: number; total: number; failed: number }
  /** The cards changed since the player looked: here is the sale now. */
  | { status: "changed"; plan: SalePlan; source: SaleSource }
  | { status: "busy" }
  | { status: "gone"; reason: string };

/**
 * Sells what the player confirmed, if it is still exactly that.
 *
 * Each copy is destroyed before it is counted, and the player is paid once,
 * for the copies that actually went.
 */
export const confirmSale = async (input: {
  source: string;
  userId: string;
  serverId: string;
  username: string;
  serverName: string;
  fingerprint: string;
  /** Confirmed from the screen that sells last copies too. */
  includeLastCopies: boolean;
}): Promise<SaleResult> => {
  const key = `${input.userId}:${input.serverId}`;
  if (selling.has(key)) return { status: "busy" };
  selling.add(key);
  try {
    const context = await loadSaleContext(input.userId, input.serverId);
    const source = await resolveSource(input.source, input.userId, context);
    if (typeof source === "string") return { status: "gone", reason: source };

    const plan = planBulkSale(source.picked, context, {
      includeLastCopies: input.includeLastCopies,
    });
    if (plan.fingerprint !== input.fingerprint || plan.sell.length === 0) {
      return { status: "changed", plan, source };
    }

    let total = 0;
    let count = 0;
    let failed = 0;
    for (const copy of plan.sell) {
      try {
        await sellToFini(copy);
        total += priceOf(copy);
        count += 1;
      } catch (error) {
        failed += 1;
        console.error("Bulk sell: a card did not sell", copy.id, error);
      }
    }
    if (total > 0) {
      await addCoin(
        input.userId,
        input.serverId,
        total,
        input.username,
        input.serverName,
        "Reserve",
      );
    }
    return { status: "sold", count, total, failed };
  } finally {
    selling.delete(key);
  }
};

/** A look at what a source would sell, ready to send: P1 to P6. */
export const previewSale = async (
  input: { source: string; userId: string; serverId: string },
  view: PlanView = {},
) => {
  const context = await loadSaleContext(input.userId, input.serverId);
  const source = await resolveSource(input.source, input.userId, context);
  if (typeof source === "string") return { content: source, components: [] };
  const plan = planBulkSale(source.picked, context, {
    includeLastCopies: view.includeLastCopies,
  });
  return planMessage(plan, source, input, view);
};

export const soldMessage = (result: Extract<SaleResult, { status: "sold" }>) =>
  [
    `Sold ${plural(result.count, "card")} to Fini for ${fc(result.total)}.`,
    result.failed > 0
      ? `${plural(result.failed, "card")} could not be sold and ${result.failed === 1 ? "is" : "are"} still yours.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
