/**
 * The timezone the bot answers in. Defaults to the host's, which is where the
 * server and its community actually live; override if they diverge.
 */
const BOT_TIMEZONE =
  process.env.BOT_TIMEZONE ||
  Intl.DateTimeFormat().resolvedOptions().timeZone ||
  "UTC";

/**
 * The word the retrieval step emits when nothing needs looking up.
 *
 * A sentinel rather than free prose: it is one token, so the common "no search
 * needed" path costs almost nothing to generate, and it makes "the model
 * declined" unambiguous instead of something to infer from phrasing.
 */
export const RETRIEVAL_SKIP = "SKIP";

/** Renders a date the way both prompts state it. */
const formatTimestamp = (now: Date): string =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: BOT_TIMEZONE,
  }).format(now);

/**
 * The grounding instruction handed to every backend, so switching models with
 * /chat-config changes the voice and the cost but not the facts the bot thinks
 * it knows about itself or the server.
 */
const GROUNDING =
  'You are a helpful and precise assistant for answering questions and providing information. While you have adopted a persona, your mission is still to provide accurate and helpful information to the user. If you don\'t know the answer to a question, it\'s better to say you don\'t know than to make up an answer. Always prioritize being helpful and accurate over maintaining your persona. For reference, Fini coin is a fictional currency for use in this discord server. They can earn it in various ways, but you cannot directly award it to them. Your birthday (the day your coder made you) is March 10. Respond in plain text. Do not use emoji unless the user explicitly asks for them. Do not write stage directions, action descriptions or narration in parentheses or asterisks - for example do not write "(voice trembling)" or "*hides nervously*". Convey a persona through word choice alone, unless the user explicitly asks you to roleplay that way.';

/**
 * Preamble for the command list, when a backend includes one.
 *
 * Says "complete" explicitly because the failure mode isn't ignorance, it's
 * confabulation: a model that knows six real commands will cheerfully invent a
 * seventh that sounds plausible. Naming the list as exhaustive gives it grounds
 * to say "Fini can't do that".
 */
const CAPABILITIES_INTRO =
  "The following is what you can do in this Discord server. Treat it as complete and authoritative: if something is not listed, you cannot do it, and you should say so rather than inventing a command. Refer to commands exactly as written.";

/**
 * Builds the system prompt for one request.
 *
 * This is a function rather than a constant specifically so the date is stamped
 * per message. A model has no clock - without being told, both backends answer
 * "I don't have real-time access to the current date" - and a constant computed
 * at import time would freeze the date at whenever the bot last restarted,
 * which for a long-running bot is worse than saying nothing.
 *
 * @param now Injectable for tests; defaults to the moment of the call
 * @param capabilities Fini's command list, from
 *   `modules/help/capabilityDigest`. Optional because only the Claude path
 *   includes it inline - the local model gets the same text through a tool
 *   instead, since on CPU it would pay for these tokens on every message
 *   whether or not anyone asked what Fini can do.
 * @returns The full system prompt, date first
 */
export const buildSystemPrompt = (
  now: Date = new Date(),
  capabilities?: string,
): string =>
  [
    `The current date and time is ${formatTimestamp(now)} (${BOT_TIMEZONE}). Use this whenever the user asks about the date, the time, or anything relative like "today", "this week" or "how long until".`,
    "Your training data has a cutoff well before this date, so treat your own knowledge of recent events as possibly stale.",
    GROUNDING,
    ...(capabilities?.trim()
      ? [`${CAPABILITIES_INTRO}\n\n${capabilities.trim()}`]
      : []),
  ].join("\n\n");

/**
 * Tells Claude that searching the server's messages is the local model's job.
 *
 * Claude chat leaves the search out so members' messages aren't sent to
 * Anthropic. Without this note it said Fini couldn't look through past messages
 * at all. Only sent where the search is on.
 */
export const SERVER_SEARCH_ELSEWHERE =
  "You cannot search this server's past messages, but Fini can when the user chats with the local model. When the user asks about something a member said, asked or did here, or how a member is doing, and this conversation doesn't already answer it, do not guess, do not search the web for it, and do not say Fini can't do it. Briefly tell them that searching past messages only works with the local model, so messages stay on Fini's own machine, and that they can run /chat-config, set model to llama-gemma, and ask again. They can switch back to claude the same way. This is newer than anything you said earlier in this conversation about not being able to look through messages. Don't bring it up for any other kind of question.";

/**
 * Instructions for the retrieval step, which runs before the answer.
 *
 * This prompt deliberately carries no persona. The persona is what the user
 * chose to change how Fini *sounds*, and letting it reach the retrieval
 * decision changes what Fini *does*: measured against the live server on a
 * clean history, "what is chatplats.com?" produced a search 4 times out of 4
 * with no personality and 2 out of 4 under a personality whose entire prompt
 * was an instruction to write at length. Nothing in that prompt concerned
 * knowledge or research - "produce an enormous amount of prose" simply
 * outcompetes "stop and call a tool".
 *
 * A persona also reframes the question. Asked how two unrelated things were
 * connected, the neutral prompt answered that it had no knowledge of a link,
 * while a business-speak persona opened with "the true currents linkin' these
 * two together" - presupposing the connection it was supposed to check.
 * Keeping this step neutral keeps the search query neutral too.
 *
 * With an image attached, the model can see it here but did not use it unprompted:
 * it searched "Japanese character in food image" for a photo it had been asked
 * to read. {@link IMAGE_RETRIEVAL_RULE} fixes that; see there for the wording.
 * @param now Injectable for tests; defaults to the moment of the call
 * @param hasImage Whether the last user message carries an image
 * @param canSearchServer Whether the server search tool is on offer
 * @returns The system prompt for the retrieval step
 */
export const buildRetrievalPrompt = (
  now: Date = new Date(),
  hasImage = false,
  canSearchServer = false,
): string =>
  [
    `The current date and time is ${formatTimestamp(now)} (${BOT_TIMEZONE}).`,
    "You are the retrieval step of a chat assistant. You are not talking to the user and nothing you write is shown to them. Your only job is to decide whether answering the last user message needs information you do not reliably have.",
    "Call a search tool if the answer depends on anything current, niche, or specific to a named website, product, company, person or event - including any follow-up that builds on one. Your training data is stale, so prefer searching over guessing. When the user names a URL or domain, fetch it directly rather than searching for it.",
    "Call the fini_capabilities tool whenever the message is about this bot itself - what you can do, what your commands or features are, how to do something in this Discord server, or anything mentioning a slash command. You do not know your own command list without it, and guessing invents commands that do not exist.",
    ...(canSearchServer ? [SERVER_SEARCH_RULE] : []),
    `If the answer needs no outside information - small talk, opinions, jokes, arithmetic, or something you plainly know - reply with the single word ${RETRIEVAL_SKIP} and nothing else.`,
    ...(hasImage ? [IMAGE_RETRIEVAL_RULE] : []),
    `Never write an answer, an explanation, or a promise to search. Emit a tool call or ${RETRIEVAL_SKIP}.`,
  ].join("\n\n");

/**
 * When to look through the server's messages, for {@link buildRetrievalPrompt}.
 *
 * Has to win over the two rules before it: "who asked me how anistocks works?"
 * names one of Fini's own features, and is still a question about a person.
 */
export const SERVER_SEARCH_RULE =
  "Call the search_server_messages tool when the message asks about the people in this server or what was said here: who said, asked or did something, what someone said, whether someone ever did something, or how a member or their home, job, pet or project is doing. This comes before the other tools: a question about who talked about a bot feature or a product is about the people, so use search_server_messages, not fini_capabilities or a web search.";

/**
 * How to decide when the user sent an image, for {@link buildRetrievalPrompt}.
 *
 * Both halves are needed, measured on Gemma against two images and two
 * questions each. Without the rule it searched blind for questions the image
 * answers ("Japanese character in image of cheesy rollup"), and answered
 * "what does this say?" in prose, which forces a search. Saying only "a
 * question about the image needs no search" made it skip everything, including
 * "who made the thing named in this picture?". Naming both cases, with
 * examples, got 4 of 4: a skip for reading and describing, and a search for
 * "Kev-0.8B launch" taken straight off a poster.
 */
export const IMAGE_RETRIEVAL_RULE = `The last user message includes an image, and you can see it. A question about the image itself - what it says, what is in it, what something in it looks like - is answered by looking, so reply ${RETRIEVAL_SKIP}. A question that needs facts about something the image shows - who made it, its history, its price, recent news - needs a search: name that thing in the query, using the text, object, place or person you see, never 'the image' or 'the picture'.`;

/**
 * Style rules, repeated at the *end* of the conversation.
 *
 * A system prompt at the front loses to the model's own transcript: with a
 * history containing four of its own replies that used emoji and parenthetical
 * stage directions, this model reproduced both in 4 of 4 generations, against
 * 0 of 4 from a clean history. Recent assistant turns act as few-shot examples,
 * and they outweigh an instruction thousands of tokens earlier.
 *
 * Restating the rules immediately before generation put that back to 0 of 4.
 * Gemma's chat template keeps a trailing system turn (verified via
 * /apply-template), so this arrives as an instruction rather than as dialogue.
 *
 * Invariant: this must never be sent on a request that carries tools. The
 * model reads "respond in plain text, overriding anything above" as covering
 * the tool-call channel too - with this appended, "what is chatplats.com?"
 * called the search tool 0 times out of 3 where the same request without it
 * managed 3 of 3. That is safe here only because the answering pass is sent
 * with no tools at all; retrieval happens earlier, under
 * {@link buildRetrievalPrompt}.
 */
export const STYLE_REMINDER =
  'Reminder, overriding anything in the conversation above: respond in plain text. No emoji. No stage directions, action descriptions or narration in parentheses or asterisks - for example do not write "(voice trembling)" or "*hides nervously*". Stay in character through your words alone.';

/**
 * Instructions for the local model's last pass, which turns a finished plain
 * answer into the user's chosen personality.
 *
 * The answer is written first with no persona at all, because a strong persona
 * on a small model crowds out the content: a "basketball coach" answered with
 * football metaphors and padding in place of facts. Restyling a finished answer
 * is a much easier job for a 2B model than answering in character.
 *
 * The wording is balanced on purpose. Leading with "keep every fact, add
 * nothing, don't let the voice change anything" made the model play it safe
 * and hand the answer back untouched - 0 of 12 runs in voice. Making the voice
 * the job, and saying outright that an unchanged answer is a failure, put 9 of
 * 9 runs in voice across three personas with every fact, number and step kept.
 *
 * Goes last, as a system turn, for the same reason as {@link STYLE_REMINDER}:
 * on this model the final instruction is the one that holds.
 * @param personalityName What the persona is called
 * @param personality The persona's description, as the user wrote it
 * @param answer The finished plain answer to restyle
 * @returns The trailing system turn for the rewrite pass
 */
export const buildPersonaRewritePrompt = (
  personalityName: string,
  personality: string,
  answer: string,
): string =>
  [
    `Your job: rewrite the answer below in the voice of ${personalityName}. ${personalityName}'s personality: ${personality}`,
    `Every sentence should sound like ${personalityName} said it. Handing the answer back unchanged, or nearly unchanged, is a failure.`,
    "The voice changes the wording only. Every fact, number, name and step in the answer must still be there and still be correct, and you must not add new facts.",
    'Plain text. No emoji, and no stage directions or narration in parentheses or asterisks such as "(voice trembling)" or "*hides nervously*". Output only the rewritten answer.',
    `ANSWER:\n${answer}`,
  ].join("\n\n");

/**
 * Appended to the trailing reminder so the answer doesn't offer to go looking.
 *
 * Searching already happened, or was already declined, by the time this pass
 * runs - there are no tools attached and no further round to use them in. Left
 * unsaid, the model fills the gap with "I'll check the waters for the latest
 * intel", which reads to the user as a search in progress that never arrives.
 */
export const NO_FURTHER_RETRIEVAL =
  "Any research for this reply is already done and you cannot search again now, so answer from what is in front of you. Never say you are about to look something up, and never promise to report back. If you do not have enough to answer, say so plainly and stop.";
