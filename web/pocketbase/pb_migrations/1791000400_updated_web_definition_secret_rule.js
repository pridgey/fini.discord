/// <reference path="../pb_data/types.d.ts" />

/**
 * The same Secret Art rule, written so it is cheap to check.
 *
 * The first rule reached the copies through `@collection.web_card`, which
 * Pocketbase joins without tying it to the definition: every definition was
 * paired with every copy before the rule was checked. With 950 definitions and
 * 5,000 copies that took about four seconds a load on a fast machine, and
 * grew with every pack opened. The back-relation joins a definition to its own
 * copies only, so the check takes milliseconds. Who sees what is unchanged.
 */
const SIGNED_IN = '@request.auth.id != ""';

const before = [
  SIGNED_IN,
  "&& (secret_art = false || (",
  "@collection.web_card.definition ?= id",
  "&& @collection._externalAuths.recordRef ?= @request.auth.id",
  '&& @collection._externalAuths.provider ?= "discord"',
  "&& @collection._externalAuths.providerId ?= @collection.web_card.owner",
  "))",
].join(" ");

const after = [
  SIGNED_IN,
  "&& (secret_art = false || (",
  "web_card_via_definition.owner ?= @collection._externalAuths.providerId",
  "&& @collection._externalAuths.recordRef ?= @request.auth.id",
  '&& @collection._externalAuths.provider ?= "discord"',
  "))",
].join(" ");

const setRule = (app, rule) => {
  const definitions = app.findCollectionByNameOrId("web_definition");
  definitions.listRule = rule;
  definitions.viewRule = rule;
  app.save(definitions);
};

migrate(
  (app) => setRule(app, after),
  (app) => setRule(app, before),
);
