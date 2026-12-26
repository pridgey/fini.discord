import { useMemo, useState } from "react";
import {
  applyFilters,
  buybackOf,
  compositionOf,
  duplicatesToSell,
  KEEP_LABEL,
  type Keep,
  NO_FILTERS,
  gapsApply,
  layoutCollection,
  setProgress,
  tierOf,
  TIERS,
  type Filters,
} from "../lib/cards";
import { faceUrl } from "../lib/pb";
import { useRemembered } from "../lib/store";
import type { Card, Deck, Meta } from "../lib/types";
import { Chip, Empty, MixBar } from "./bits";
import { CardModal } from "./CardModal";
import { CardView } from "./CardView";
import { FilterBar } from "./FilterBar";

export const CollectionPage = ({
  cards,
  decks,
  meta,
  onMark,
}: {
  cards: Card[];
  decks: Deck[];
  meta: Meta;
  /** Marks cards: shown at once, and sent to Fini behind the scenes. */
  onMark?: (cards: Card[], change: { favorite?: boolean; to_sell?: boolean }) => void;
}) => {
  // A collection opens as a binder: every set in number order.
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, sort: "set" });
  const [open, setOpen] = useState<{ card: Card; copies: Card[] } | null>(null);
  const [gapsChoice, setGapsChoice] = useRemembered("finicards.gaps", "on");
  const [pilesChoice, setPilesChoice] = useRemembered("finicards.piles", "on");
  const gaps = gapsChoice === "on";
  const piles = pilesChoice === "on";

  const sections = useMemo(
    () => layoutCollection(cards, filters, meta, { gaps, piles }),
    [cards, filters, meta, gaps, piles],
  );
  const shown = useMemo(() => applyFilters(cards, filters, meta).length, [cards, filters, meta]);
  const progress = useMemo(() => setProgress(cards), [cards]);
  const mix = useMemo(() => compositionOf(cards), [cards]);
  const held = useMemo(() => {
    const tiers = new Set(cards.map(tierOf));
    return TIERS.filter((tier) => tiers.has(tier));
  }, [cards]);

  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  const foils = cards.filter((card) => card.foil).length;
  const specials = cards.filter((card) => card.legendary || card.def.secret_art).length;
  const canGap = gapsApply(filters);

  // The to-sell list, what it's worth, and the spare copies that could join it.
  const toSell = useMemo(() => cards.filter((card) => card.to_sell), [cards]);
  const toSellValue = toSell.reduce((sum, card) => sum + buybackOf(card, meta), 0);
  const spares = useMemo(() => duplicatesToSell(cards, decks, meta), [cards, decks, meta]);
  const [confirming, setConfirming] = useState(false);
  const keptNote = (Object.keys(KEEP_LABEL) as Keep[])
    .filter((reason) => spares.kept[reason])
    .map((reason) => KEEP_LABEL[reason])
    .join(", ");

  if (cards.length === 0) {
    return (
      <Empty title="No cards on this server yet">
        Open a pack in Discord with <code>/finicard pack</code> and it will show up here.
      </Empty>
    );
  }

  return (
    <>
      <section className="summary">
        <div className="stat-tile">
          <span>Cards</span>
          <b>{cards.length}</b>
          <MixBar mix={mix} />
        </div>
        <div className="stat-tile">
          <span>Foils</span>
          <b>{foils}</b>
          <small>{specials ? `${specials} Secret Art or Legendary` : "No Secret Arts or Legendaries yet"}</small>
        </div>
        <div className="stat-tile stat-sell">
          <span>To sell</span>
          <b>{toSell.length}</b>
          <small>
            {toSell.length
              ? <>Fini pays {toSellValue.toLocaleString("en-US")} fc. Sell them with <code>/finicard sell-marked</code>.</>
              : "Nothing marked yet."}
          </small>
          <div className="tile-actions">
            {toSell.length > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort, toSell: !filters.toSell })}
              >
                {filters.toSell ? "Show all" : "Show them"}
              </button>
            )}
            <button
              type="button"
              className="link"
              disabled={!onMark || spares.mark.length === 0}
              title={spares.mark.length === 0 ? "No spare copies to mark" : undefined}
              onClick={() => setConfirming(true)}
            >
              Mark duplicates…
            </button>
          </div>
          {confirming && (
            <div className="tile-confirm" role="alertdialog" aria-label="Mark duplicates to sell">
              <p>
                Mark <b>{spares.mark.length}</b> spare {spares.mark.length === 1 ? "copy" : "copies"} to sell? Fini
                would pay {spares.value.toLocaleString("en-US")} fc for them.
              </p>
              <p className="hint">
                One copy of every card stays unmarked{keptNote ? `, and ${keptNote} are left alone` : ""}. Nothing is
                sold until you run <code>/finicard sell-marked</code>.
              </p>
              <div className="tile-actions">
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    onMark?.(spares.mark, { to_sell: true });
                    setConfirming(false);
                  }}
                >
                  Mark {spares.mark.length}
                </button>
                <button type="button" className="button" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="stat-tile stat-sets">
          <span>Sets</span>
          <div className="sets">
            {progress.map((entry) => (
              <button
                type="button"
                key={entry.set}
                className="set"
                data-active={filters.set === entry.set}
                onClick={() => setFilters({ ...filters, set: filters.set === entry.set ? 0 : entry.set })}
                title={`Show set ${entry.set}`}
              >
                <span>
                  Set {entry.set}
                  <b>
                    {entry.owned}
                    <i>/{entry.size || "?"}</i>
                  </b>
                </span>
                <span className="set-track">
                  <i style={{ width: `${entry.size ? Math.min((entry.owned / entry.size) * 100, 100) : 0}%` }} />
                </span>
                {entry.secrets > 0 && <em>+{entry.secrets} secret</em>}
              </button>
            ))}
          </div>
        </div>
      </section>

      <FilterBar
        filters={filters}
        onChange={setFilters}
        sets={progress.map((entry) => entry.set)}
        tiers={held}
        alts={cards.some((card) => card.def.alt_art)}
        shown={shown}
        total={cards.length}
        extra={
          <>
            <Chip
              active={gaps && canGap}
              disabled={!canGap}
              onClick={() => setGapsChoice(gaps ? "off" : "on")}
              title={
                canGap
                  ? "Leave a blank for each card of a set you do not have"
                  : "Blanks show when sorted by set number with no other filters"
              }
            >
              Gaps
            </Chip>
            <Chip
              active={piles}
              onClick={() => setPilesChoice(piles ? "off" : "on")}
              title="Stack copies of the same card into one pile"
            >
              Piles
            </Chip>
          </>
        }
      />

      {sections.length === 0 ? (
        <Empty title="Nothing matches">Loosen the filters to see more of your collection.</Empty>
      ) : (
        sections.map((section) => (
          <section key={section.set ?? "all"} className="binder">
            {section.set !== null && (
              <h2 className="binder-head">
                {section.set ? `Set ${section.set}` : "No set"}
                {section.size > 0 && (
                  <span>
                    <b>{section.owned}</b> of {section.size}
                  </span>
                )}
              </h2>
            )}
            <div className="grid">
              {section.tiles.map((tile) =>
                tile.kind === "gap" ? (
                  <div className="slot slot-empty" key={tile.key} aria-label={`Number ${tile.number}, not collected`}>
                    <b>{tile.number}</b>
                    <span>of {tile.of}</span>
                  </div>
                ) : (
                  <div className="slot" key={tile.key} data-pile={tile.cards.length > 1}>
                    {/* Duplicates sit under the best copy, as a pile. */}
                    {tile.cards
                      .slice(1, 3)
                      .reverse()
                      .map((under, index, below) => (
                        <span
                          key={under.id}
                          className="pile-under"
                          aria-hidden="true"
                          style={{ ["--depth" as string]: below.length - index }}
                        >
                          {faceUrl(under) && <img src={faceUrl(under)} alt="" loading="lazy" />}
                        </span>
                      ))}
                    <CardView
                      card={tile.cards[0]}
                      meta={meta}
                      onClick={() => setOpen({ card: tile.cards[0], copies: tile.cards })}
                    />
                    {tile.cards.length > 1 && <span className="slot-count">×{tile.cards.length}</span>}
                  </div>
                ),
              )}
            </div>
          </section>
        ))
      )}

      {open && (
        <CardModal
          // The card as last loaded, so a mark shows once Fini has made it.
          card={byId.get(open.card.id) ?? open.card}
          copies={open.copies.map((copy) => byId.get(copy.id) ?? copy)}
          meta={meta}
          decks={decks}
          onPick={(card) => setOpen({ card, copies: open.copies })}
          onClose={() => setOpen(null)}
          onMark={onMark}
        />
      )}
    </>
  );
};
