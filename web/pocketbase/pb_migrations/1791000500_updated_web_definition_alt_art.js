/// <reference path="../pb_data/types.d.ts" />

/**
 * Marks a card as an alt art: another card of a character at a rarity it
 * already has. The site prints its code with an A and can filter for it.
 */
migrate(
  (app) => {
    const definitions = app.findCollectionByNameOrId("web_definition");
    definitions.fields.add(new Field({ name: "alt_art", type: "bool" }));
    app.save(definitions);
  },
  (app) => {
    const definitions = app.findCollectionByNameOrId("web_definition");
    definitions.fields.removeByName("alt_art");
    app.save(definitions);
  },
);
