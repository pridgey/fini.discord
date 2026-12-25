/// <reference path="../pb_data/types.d.ts" />

/**
 * `v2_card_definition.alt_art` marks a card as an alt art: another card of a
 * character at a rarity it already has, with its own art, stats and active
 * flag. It is a card like any other in every rule; the flag is what adds an
 * `A` to its printed rarity code: `FAA`.
 */

const CARD_DEFINITION_ID = "pbc_2100000001";

migrate(
  (app) => {
    const definitions = app.findCollectionByNameOrId(CARD_DEFINITION_ID);
    definitions.fields.add(
      new Field({
        hidden: false,
        id: "bool2100000124",
        name: "alt_art",
        presentable: false,
        required: false,
        system: false,
        type: "bool",
      }),
    );
    return app.save(definitions);
  },
  (app) => {
    const definitions = app.findCollectionByNameOrId(CARD_DEFINITION_ID);
    definitions.fields.removeById("bool2100000124");
    return app.save(definitions);
  },
);
