/** A name someone goes by. One person can have several. */
export type PersonName = { id: string; name: string };

export type Speakers = {
  /** Whose messages the question asks for. Empty when it's nobody's in particular. */
  ids: string[];
  /** The question with their names taken out, leaving what it's about. */
  topic: string;
};

/** What comes right before the name: "what did", "the last time", "has". */
const CUE =
  "what|when|where|which|why|how|(?:did|does|do|has|have|had|is|was)(?:n['’]?t)?|that|anything|everything|something|things?|stuff|times?|messages?";

/** What can sit between the name and the verb: "did Sam ever actually say". */
const BETWEEN =
  "ever|never|not|last|first|actually|even|once|just|really|also|always|usually|recently|previously|already|been|be|have|start|started|stop|stopped|keep|kept|used|want|wanted|like|love|to";

const SPEAKING =
  "say|says|said|saying|talk|talks|talked|talking|mention|mentions|mentioned|mentioning|tell|tells|told|telling|ask|asks|asked|asking|post|posts|posted|posting|write|wrote|written|writing|share|shares|shared|sharing|send|sent|sending|link|linked|think|thinks|thought|feel|feels|felt|joke|joked|joking|complain|complains|complained|complaining|suggest|suggests|suggested|recommend|recommends|recommended|claim|claims|claimed|admit|admitted|explain|explained|describe|described|promise|promised|bring up|brought up|call|calls|called|calling";

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "What was Sam told?" is about what other people said to Sam. */
const isPassive = (cue: string, between: string, verb: string): boolean =>
  /^(?:told|asked|called|sent|posted|mentioned)$/i.test(verb) &&
  (/^(?:is|was)/i.test(cue) || /\bbeen?\b/i.test(between));

/**
 * Works out whose words a question is after, as in "when did Sam last talk
 * about boats?".
 *
 * Strict on purpose. "How's Sam's garden?" and "who told Sam?" are often
 * answered by someone else's message, so anything not clearly about what a
 * person said is left to search everyone.
 * @param people Every name people here go by
 */
export const findSpeakers = (
  question: string,
  people: PersonName[],
): Speakers => {
  const names = people
    .filter(({ name }) => /[\p{L}\p{N}]{2}/u.test(name))
    // Longest first, so "Sam Smith" isn't read as "Sam".
    .sort((a, b) => b.name.length - a.name.length);
  const nobody = { ids: [], topic: question };
  if (!names.length) return nobody;

  const anyName = `(?:<@!?\\d+>|@?(?:${names.map(({ name }) => escapeRegExp(name)).join("|")})(?![\\p{L}\\p{N}_]|['’]s))`;
  const asked = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?<cue>${CUE})\\s+(?<who>${anyName}(?:(?:\\s*,\\s*|\\s+)(?:(?:and|or|&)\\s+)?${anyName})*)\\s+(?<between>(?:(?:${BETWEEN})\\s+)*)(?<verb>${SPEAKING})(?![\\p{L}\\p{N}_])`,
    "giu",
  );

  const ids = new Set<string>();
  const topic = question.replace(asked, (...args) => {
    const phrase: string = args[0];
    const { cue, who, between, verb } = args.at(-1) as Record<string, string>;
    if (isPassive(cue, between, verb)) return phrase;

    for (const [match] of who.matchAll(new RegExp(anyName, "giu"))) {
      const mentioned = match.match(/^<@!?(\d+)>$/)?.[1];
      const name = match.replace(/^@/, "").toLowerCase();
      if (mentioned) ids.add(mentioned);
      for (const person of names) {
        if (person.name.toLowerCase() === name) ids.add(person.id);
      }
    }
    return `${cue} they ${between}${verb}`;
  });

  return ids.size ? { ids: [...ids], topic } : nobody;
};
