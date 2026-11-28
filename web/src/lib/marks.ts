import { useCallback, useEffect, useRef, useState } from "react";
import { ask } from "./store";
import type { Card } from "./types";

/**
 * Favorite and To sell, without waiting for Fini.
 *
 * A mark shows the moment it's made. Behind it, marks are gathered for a
 * moment and sent as one request per server, one request at a time, so a run
 * of clicks - or "mark every duplicate" - is a single trip to the mailbox. A
 * mark stays shown over the loaded collection until the collection agrees with
 * it. If Fini refuses one, it's taken back, unless the card has been marked
 * again since.
 */

export type Marks = { favorite: boolean; to_sell: boolean };
export type MarkChange = { card: string; favorite?: boolean; to_sell?: boolean };

/** A change made to marks. A card is never both, so setting one clears the other. Pure. */
export const applyChange = (now: Marks, change: MarkChange): Marks => {
  const next = { ...now };
  if (change.favorite !== undefined) next.favorite = change.favorite;
  if (change.to_sell !== undefined) next.to_sell = change.to_sell;
  if (change.favorite) next.to_sell = false;
  if (change.to_sell) next.favorite = false;
  return next;
};

type Shown = Marks & { seq: number };

/** The cards with the marks shown over them. Pure. */
export const withMarks = (cards: Card[], shown: Map<string, Marks>): Card[] =>
  shown.size === 0
    ? cards
    : cards.map((card) => {
        const marks = shown.get(card.id);
        return marks && (marks.favorite !== card.favorite || marks.to_sell !== card.to_sell)
          ? { ...card, favorite: marks.favorite, to_sell: marks.to_sell }
          : card;
      });

/**
 * Drops marks the loaded cards now agree with, or whose card is gone, unless
 * they're still on their way to Fini. Pure.
 */
export const settle = (shown: Map<string, Shown>, cards: Card[], unsent: Set<string>): Map<string, Shown> => {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const next = new Map(shown);
  for (const [id, marks] of shown) {
    if (unsent.has(id)) continue;
    const card = byId.get(id);
    if (!card || (card.favorite === marks.favorite && card.to_sell === marks.to_sell)) next.delete(id);
  }
  // The same map when nothing went, so React has nothing to redraw.
  return next.size === shown.size ? shown : next;
};

/** How long marks are gathered before they're sent. */
const GATHER_MS = 350;

/**
 * @param cards Every loaded card, across servers
 * @param onRefused Told what Fini said when it refuses a mark
 */
export const useMarks = (cards: Card[], onRefused: (message: string) => void) => {
  const [shown, setShown] = useState<Map<string, Shown>>(new Map());
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  /** Changes waiting to go, by server, in the order they were made. */
  const waiting = useRef(new Map<string, MarkChange[]>());
  /** Cards with a change not yet answered: kept shown whatever the collection says. */
  const unsent = useRef(new Map<string, number>());
  const sending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const hold = (ids: string[], by: number) => {
    for (const id of ids) {
      const count = (unsent.current.get(id) ?? 0) + by;
      if (count > 0) unsent.current.set(id, count);
      else unsent.current.delete(id);
    }
  };

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (sending.current) return;
    sending.current = true;
    try {
      while (waiting.current.size > 0) {
        const [serverId, changes] = waiting.current.entries().next().value!;
        waiting.current.delete(serverId);
        const sentAt = seq.current;
        const result = await ask(serverId, {
          kind: "card_mark",
          payload: changes.length === 1 ? changes[0] : { cards: changes },
        });
        const ids = changes.map((change) => change.card);
        hold(ids, -1);
        if (!result.ok) {
          onRefused(result.message);
          // Take back what was refused, unless it was marked again since.
          setShown((current) => {
            const next = new Map(current);
            for (const id of ids) if ((next.get(id)?.seq ?? Infinity) <= sentAt) next.delete(id);
            return next;
          });
        } else {
          setShown((current) => settle(current, cardsRef.current, new Set(unsent.current.keys())));
        }
      }
    } finally {
      sending.current = false;
    }
  }, [onRefused]);

  /** Marks cards now, and sends the change to Fini shortly. */
  const mark = useCallback(
    (targets: Card[], change: Omit<MarkChange, "card">) => {
      if (targets.length === 0) return;
      const number = ++seq.current;
      setShown((current) => {
        const next = new Map(current);
        for (const card of targets) {
          const now = next.get(card.id) ?? { favorite: card.favorite, to_sell: card.to_sell };
          next.set(card.id, { ...applyChange(now, { card: card.id, ...change }), seq: number });
        }
        return next;
      });
      for (const card of targets) {
        const list = waiting.current.get(card.server_id) ?? [];
        list.push({ card: card.id, ...change });
        waiting.current.set(card.server_id, list);
      }
      hold(
        targets.map((card) => card.id),
        1,
      );
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), GATHER_MS);
    },
    [flush],
  );

  // A fresh load that agrees with a mark lets it go.
  useEffect(() => {
    setShown((current) =>
      current.size === 0 ? current : settle(current, cards, new Set(unsent.current.keys())),
    );
  }, [cards]);

  // Leaving the page sends what's gathered rather than dropping it.
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && void flush();
    const leave = () => void flush();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
    };
  }, [flush]);

  return { shown, mark };
};
