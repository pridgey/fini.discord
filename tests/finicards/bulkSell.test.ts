import { describe, expect, test } from "bun:test";
import {
  MARKED_SOURCE,
  planMessage,
} from "../../modules/finicards/bulkSell";
import {
  planBulkSale,
  type SaleContext,
} from "../../modules/finicards/sellGuard";
import type { OwnedCard } from "../../modules/finicards/types";

/** The bulk sale's screens, P1 to P6, as the player sees them. */

let next = 0;
const copy = (
  name: string,
  overrides: Partial<OwnedCard> = {},
  rarity = "common",
): OwnedCard => {
  next += 1;
  return {
    id: `copy${next}`,
    user_id: "u",
    server_id: "s",
    identifier: "u-s",
    card: name,
    foil: false,
    acquired_from: "pack",
    created: "2026-11-01 00:00:00",
    ...overrides,
    definition: { id: name, card_name: name, rarity },
  } as OwnedCard;
};

const context = (collection: OwnedCard[]): SaleContext => ({
  collection,
  decks: [],
  inPlay: new Set(),
});

const ids = { source: "ctx123", userId: "u" };

const screen = (
  picked: OwnedCard[],
  collection: OwnedCard[],
  options: { includeLastCopies?: boolean; source?: string } = {},
) => {
  const plan = planBulkSale(picked, context(collection), options);
  const message = planMessage(
    plan,
    { label: "Taylor — Set 3", picked },
    { ...ids, source: options.source ?? ids.source },
    options,
  );
  const buttons = message.components.flatMap((row) =>
    row.toJSON().components.map((button) => {
      const { label, custom_id } = button as { label: string; custom_id: string };
      return { label, step: custom_id.split(":").slice(3).join(":") };
    }),
  );
  return { plan, content: message.content, buttons };
};

describe("the bulk sale's screens", () => {
  const [n1, n2, n3] = [copy("Nemona"), copy("Nemona"), copy("Nemona")];
  const ruby = copy("Baby Ruby");
  const favorite = copy("Pabu", { favorite: true });
  const everything = [n1, n2, n3, ruby, favorite];

  test("P1: sells spares, keeps last copies, offers to sell them too", () => {
    const { content, buttons, plan } = screen(everything, everything);
    expect(content).toContain("-# Taylor — Set 3");
    expect(content).toContain("**Sell 2 cards to Fini for 4 fc?**");
    expect(content).toContain("- Nemona ×2 · 4 fc");
    expect(content).toContain(
      "**Keeping your last copy of 2 cards**, so you still own one of each.",
    );
    expect(content).toContain("**Also kept: 1 card** (1 favorite).");
    expect(buttons).toEqual([
      { label: "Keep them", step: "cancel" },
      { label: "Also sell last copies (+2 cards, +4 fc)", step: "all" },
      { label: "Sell 2 cards for 4 fc", step: `confirm:${plan.fingerprint}` },
    ]);
  });

  test("P2: names each last copy, and confirms separately", () => {
    const { content, buttons, plan } = screen(everything, everything, {
      includeLastCopies: true,
    });
    expect(content).toContain(
      "**Sell 4 cards to Fini for 8 fc, including your last copy of 2 cards?**",
    );
    expect(content).toContain("You won't own these cards anymore:");
    expect(content).toContain("- Baby Ruby · 2 fc");
    expect(content).toContain("- Nemona · 2 fc");
    expect(content).toContain("Also selling 2 spare copies · 4 fc.");
    expect(content).toContain("**Still kept: 1 card** (1 favorite).");
    expect(buttons).toEqual([
      { label: "Back", step: "back" },
      {
        label: "Sell 4 cards, including 2 last copies",
        step: `confirmall:${plan.fingerprint}`,
      },
    ]);
  });

  test("P3: no last copies, no button for them", () => {
    const spare = copy("Nemona");
    const { content, buttons } = screen([n1, n2], [n1, n2, spare]);
    expect(content).not.toContain("last cop");
    expect(buttons.map((button) => button.step)).toEqual([
      "cancel",
      expect.stringMatching(/^confirm:/),
    ]);
  });

  test("P4: only last copies could go", () => {
    const { content, buttons } = screen([ruby, favorite], [ruby, favorite]);
    expect(content).toContain("**Nothing here sells without a last copy.**");
    expect(content).toContain("Your last copies: Baby Ruby · 2 fc together.");
    expect(buttons).toEqual([
      { label: "Keep them", step: "cancel" },
      { label: "Sell last copies…", step: "all" },
    ]);
  });

  test("P5: everything is protected", () => {
    const fullArt = copy("Marcille", {}, "full_art");
    const { content, buttons } = screen([favorite, fullArt], [favorite, fullArt]);
    expect(content).toContain(
      "None of these can be sold in bulk. **Kept: 2 cards** (1 favorite, 1 Full Art or rarer).",
    );
    expect(buttons).toEqual([]);
  });

  test("P6: nothing marked, or nothing found", () => {
    expect(screen([], everything, { source: MARKED_SOURCE }).content).toContain(
      "Nothing is marked To sell. Mark cards on the website",
    );
    expect(screen([], everything).content).toContain(
      "There are no cards here to sell.",
    );
  });

  test("C2: the sale as it is now, under a note", () => {
    const plan = planBulkSale(everything, context(everything));
    const { content } = planMessage(
      plan,
      { label: "Taylor — Set 3", picked: everything },
      ids,
      { note: "Your cards changed since this was shown, so nothing was sold. This is the sale now:\n" },
    );
    expect(content.startsWith("Your cards changed")).toBe(true);
    expect(content).toContain("**Sell 2 cards to Fini for 4 fc?**");
  });

  test("custom ids stay inside Discord's 100 characters", () => {
    const { buttons } = screen(everything, everything, { includeLastCopies: true });
    const longest = `v2_bulk_sell:${"c".repeat(15)}:${"9".repeat(19)}:${buttons[1].step}`;
    expect(longest.length).toBeLessThanOrEqual(100);
  });
});
