# Server message search (beta)

Lets "hey fini" answer from a server's own history: who said something, what
was decided, how someone's project is going, with a link to the message.

On for the server in `GEKIN_SERVERID` only. `SERVER_SEARCH_GUILD_IDS` (comma
separated) replaces that, and an empty value turns it off.

## How it works

1. **Index.** Messages are kept in `search_data/search.sqlite`, grouped into
   overlapping runs of eight. Each run gets a vector from EmbeddingGemma, for
   matching by meaning, and an entry in a keyword index.
2. **Decide.** In local chat, Gemma can pick `search_server_messages` in place
   of a web search.
3. **Search.** The closest runs by meaning, plus the best by keyword. Discord's
   own search was tried first and needs every word to appear in the message.
   If nothing uses the question's own words, the big model suggests others, so
   slang finds plain wording (`expand.ts`). That adds about three seconds, and
   is skipped if the model is down.

   Asked what someone said ("when did Sam last talk about boats?"), it only
   looks at conversations they wrote in (`speakers.ts`). Names it should know
   someone by are added with `/server-search nickname`.
4. **Answer.** The big model answers from what was found and cites messages by
   number. Code turns those into names, dates and links. If that model is down,
   Fini sends links to the closest messages instead of guessing.

Claude chat doesn't have this: it would send other people's messages to
Anthropic. It tells people to switch with `/chat-config` instead.

## What is kept private

- Only channels everyone in the server can read are indexed. Permissions are
  checked again on every search.
- Age-restricted channels are only searched from an age-restricted channel.
- Once server messages are found, that reply can't use web search.
- Edits and deletions are applied as they happen. Ones missed while the bot was
  off are caught at startup and daily, going back three days or to the last
  check, whichever is longer.
- `/server-search opt-out` deletes someone's messages and stops storing them.
- `search_data/` is gitignored. **This repo is public: never put real messages,
  names or nicknames in code, tests or issues.** Eval questions live in
  `search_data/eval.json`.

Fini's answers are saved in chat history like any other reply, so they can
outlive a message they were based on until someone runs `/clear`.

## Running it

    bun --env-file=.env run scripts/index-server-history.ts --days 365
    bun --env-file=.env run scripts/eval-server-search.ts

The first imports history and can be stopped and resumed; more `--days` later
goes further back. The bot keeps things current from there. The embedding
server is the `embed` process in `npm start` (port 8193, override with
`EMBED_API_URL`); it frees its memory after five idle minutes.
