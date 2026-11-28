import { ButtonStyle, type ContainerBuilder } from "discord.js";
import type { V2UserCardRecord } from "../../../types/PocketbaseTablesV2";

/**
 * The "Sell these" button under a page of the player's own collection. It
 * offers every card the search found, not just the page, to Fini
 * (`bulkSell.ts`). Lives apart from the sale itself so the page builders can
 * use it without pulling the pagination system in after them.
 */

export const BULK_SELL_NAMESPACE = "v2_bulk_sell";

/** Every deck's pages are headed with this, and a deck's cards are never sold from its pages. */
export const DECK_HEADING_PREFIX = "Deck: ";

/** Whether a page is the viewer's own collection, where selling makes sense. */
export const offersBulkSell = (
  items: V2UserCardRecord[],
  viewerId: string | undefined,
  heading: string | undefined,
): boolean =>
  !!viewerId &&
  items.length > 0 &&
  items.every((item) => item.user_id === viewerId) &&
  !(heading ?? "").startsWith(DECK_HEADING_PREFIX);

/**
 * The page's closing note, with the Sell button beside it when the page
 * offers one. A section rather than a row of its own: a full list page is
 * already close to Discord's 40 components a message.
 */
export const addFooter = (
  container: ContainerBuilder,
  note: string,
  sell: { contextId?: string; viewerId?: string } | null,
): void => {
  if (!sell?.contextId || !sell.viewerId) {
    container.addTextDisplayComponents((text) => text.setContent(note));
    return;
  }
  container.addSectionComponents((section) =>
    section
      .addTextDisplayComponents((text) => text.setContent(note))
      .setButtonAccessory((button) =>
        button
          .setCustomId(
            `${BULK_SELL_NAMESPACE}:${sell.contextId}:${sell.viewerId}`,
          )
          .setLabel("Sell these to Fini…")
          .setStyle(ButtonStyle.Secondary),
      ),
  );
};
