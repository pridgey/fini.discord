import { describe, expect, it } from "bun:test";
import { buildCardSvg } from "../../modules/finicards/cardArt/generateCardImage";
import { toBattleCard } from "../../modules/finicards/cardStore";
import { numberSets } from "../../modules/finicards/setNumbers";
import type { BattleCard } from "../../modules/finicards/types";
import { buildCardMessage } from "../../modules/finicards/ui/cardMessage";
import { rarityLabel } from "../../modules/finicards/ui/theme";
import type { V2CardDefinitionRecord } from "../../types/PocketbaseTablesV2";

/* An alt art is another card of a character at a rarity it already has. It
   follows that rarity's rules; the flag is what tells the two apart. */

const definition = (
  overrides: Partial<V2CardDefinitionRecord> = {},
): V2CardDefinitionRecord => ({
  id: "def1",
  card_name: "Ren Kasugai",
  series: "Beacon",
  rarity: "full_art",
  power: 2,
  wit: 2,
  heart: 11,
  card_type: "heart",
  tags: [],
  keyword: "",
  cost: 3,
  set_piece: "",
  art_url: "",
  legacy_card: "",
  population: 0,
  active: false,
  ...overrides,
});

const cardOf = (
  overrides: Partial<V2CardDefinitionRecord>,
  foil = false,
): BattleCard =>
  toBattleCard({
    id: "copy1",
    user_id: "u",
    server_id: "s",
    identifier: "u-s",
    card: "def1",
    foil,
    acquired_from: "grant",
    definition: definition(overrides),
  });

const printed = (overrides: Partial<V2CardDefinitionRecord>, foil = false) =>
  buildCardSvg(cardOf(overrides, foil), { withoutArt: true });

describe("alt arts", () => {
  it("print an A after the rarity code, and other cards don't", async () => {
    expect(await printed({ alt_art: true })).toContain(">FAA</text>");
    expect(await printed({ alt_art: true, secret_art: true })).toContain(
      ">SAA</text>",
    );
    expect(await printed({})).toContain(">FA</text>");
  });

  it("print the foil's F before the code and the alt's A after it", async () => {
    for (const [overrides, code] of [
      [{ rarity: "common" }, "FC"],
      [{ rarity: "common", alt_art: true }, "FCA"],
      [{ rarity: "uncommon", alt_art: true }, "FUA"],
      [{}, "FFA"],
      [{ alt_art: true }, "FFAA"],
      [{ secret_art: true }, "FSA"],
      [{ secret_art: true, alt_art: true }, "FSAA"],
    ] as [Partial<V2CardDefinitionRecord>, string][])
      expect(await printed(overrides, true)).toContain(`>${code}</text>`);
  });

  it("leave a foil Legendary's code alone", async () => {
    const legendary = { ...cardOf({}, true), legendary: "cosmos" };
    expect(await buildCardSvg(legendary, { withoutArt: true })).toContain(
      ">L3</text>",
    );
  });

  it("keep the text off a full-art's picture: name and ability on one line", async () => {
    const alt = await buildCardSvg(
      { ...cardOf({ alt_art: true, tags: ["mage"] }), keyword: "vanguard" },
      { withoutArt: true },
    );
    expect(alt).toMatch(/>Ren Kasugai<tspan id="ability"[^>]*>Vanguard</);
    for (const gone of ["BEACON", "MAGE", "+3 to type stat"])
      expect(alt).not.toContain(gone);
    // No placeholder left unfilled.
    expect(alt).not.toMatch(/\{[a-z_]+\}/);

    // A common's text sits under its picture already, so its alt keeps it.
    expect(await printed({ alt_art: true, rarity: "common" })).toContain(
      "BEACON",
    );
  });

  it("have their ability explained in the message, since the card doesn't", async () => {
    const said = async (alt_art: boolean) =>
      JSON.stringify(
        (
          await buildCardMessage({
            ...cardOf({ alt_art }),
            keyword: "vanguard",
          })
        )?.components,
      );
    expect(await said(true)).toContain("**Vanguard** — +3 to type stat");
    expect(await said(false)).not.toContain("+3 to type stat");
  });

  it("fit the longest names by setting them smaller, then cutting them", async () => {
    const svg = await buildCardSvg(
      {
        ...cardOf({
          alt_art: true,
          card_name: "Mistress of the Winter Constellations",
        }),
        keyword: "vanguard",
      },
      { withoutArt: true },
    );
    expect(svg).toMatch(/id="name"[^>]*font-size="12"/);
    expect(svg).toContain(">Vanguard</tspan>");
  });

  it("are named as alts in messages", () => {
    expect(rarityLabel(cardOf({ alt_art: true }))).toBe("Full Art Alt");
    expect(rarityLabel(cardOf({ alt_art: true, rarity: "common" }))).toBe(
      "Common Alt",
    );
    expect(rarityLabel(cardOf({}))).toBe("Full Art");
  });

  it("are counted in their set, right after the card they are an alt of", () => {
    const numbers = numberSets([
      // The alt's id sorts first: the flag decides, not the id.
      definition({ id: "a-alt", set: 6, alt_art: true }),
      definition({ id: "z-original", set: 6 }),
    ]);
    expect(numbers.get("z-original")).toEqual({ number: 1, setSize: 2 });
    expect(numbers.get("a-alt")).toEqual({ number: 2, setSize: 2 });
  });

  it("take no number without a set", () => {
    expect(numberSets([definition({ alt_art: true, set: 0 })]).size).toBe(0);
  });
});
