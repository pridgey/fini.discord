import { afterEach, describe, expect, it } from "bun:test";
import {
  answerFromServer,
  retrieve,
} from "../../modules/aiChat/converseWithLlama";
import { SERVER_SEARCH_TOOL_NAME } from "../../modules/aiChat/llamaTools";
import {
  SERVER_QUESTION_FLOOR,
  SERVER_QUESTION_THRESHOLD,
  asksAboutServer,
} from "../../modules/aiChat/routeModel";
import { buildRetrievalPrompt } from "../../modules/aiChat/systemPrompt";
import type { ServerSearch } from "../../modules/serverSearch";
import type { SearchResult } from "../../modules/serverSearch/search";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const router = (p: number) =>
  Response.json({ answers: { q: { probabilities: { server: p } } } });
const chat = (message: object) => Response.json({ choices: [{ message }] });
const call = (name: string, args: object) => ({
  id: name,
  function: { name, arguments: JSON.stringify(args) },
});

/** Answers the router and the chat models; records every address used. */
const stub = (p: number, reply: () => Response) => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    urls.push(String(input));
    return String(input).includes("systemone") ? router(p) : reply();
  }) as unknown as typeof fetch;
  return urls;
};

const message = {
  id: "9",
  guildId: "g",
  channelId: "c",
  authorId: "u1",
  replyToId: null,
  ts: 0,
  text: "the garden is flooded",
};
const found: SearchResult = {
  messages: [message],
  excerpts: "[1] Sam: the garden is flooded",
  closest: [message],
};
const LINK = "https://discord.com/channels/g/c/9";

const serverSearch = (searched: (string | undefined)[][] = []) =>
  ({
    guildId: "g",
    askerName: "Robin",
    people: ["Sam", "Robin"],
    nicknames: [],
    nameOf: () => "Sam",
    search: async (...args: [string, string?]) => {
      searched.push(args);
      return found;
    },
  }) satisfies ServerSearch;

const question = "how is the garden doing now?";
const conversation = [{ role: "user" as const, content: question }];
const webTool = {
  type: "function" as const,
  function: { name: "web_search" },
};

describe("asksAboutServer", () => {
  it("goes by the threshold", async () => {
    stub(SERVER_QUESTION_THRESHOLD, () => chat({}));
    expect(await asksAboutServer(question, ["Sam"])).toBe("yes");
    stub(SERVER_QUESTION_THRESHOLD - 0.01, () => chat({}));
    expect(await asksAboutServer(question, ["Sam"])).toBe("maybe");
    stub(SERVER_QUESTION_FLOOR - 0.01, () => chat({}));
    expect(await asksAboutServer(question, ["Sam"])).toBe("no");
  });

  it("needs less convincing when someone here is named", async () => {
    stub(SERVER_QUESTION_FLOOR, () => chat({}));
    expect(await asksAboutServer("how is Sam's garden?", ["Sam"])).toBe("yes");
    expect(await asksAboutServer("how is a samovar made?", ["Sam"])).toBe(
      "maybe",
    );
  });

  it("doesn't judge a message too short to stand alone", async () => {
    const urls = stub(0.99, () => chat({}));
    expect(await asksAboutServer("continue", ["Sam"])).toBe("maybe");
    expect(urls).toEqual([]);
  });
});

describe("retrieve", () => {
  it("searches the server without asking Gemma when the router is sure", async () => {
    const searched: any[] = [];
    const urls = stub(0.9, () => chat({}));
    const result = await retrieve(
      question,
      conversation,
      [webTool],
      false,
      serverSearch(searched),
    );
    expect(result.found).toBe(found);
    expect(searched).toEqual([[question]]);
    expect(urls).toHaveLength(1);
  });

  it("never runs another tool once Gemma searches the server", async () => {
    const searched: any[] = [];
    const urls = stub(SERVER_QUESTION_FLOOR, () =>
      chat({
        tool_calls: [
          call("web_search", { query: "garden" }),
          call(SERVER_SEARCH_TOOL_NAME, { question: "Sam's garden" }),
        ],
      }),
    );
    const result = await retrieve(
      question,
      conversation,
      [webTool],
      false,
      serverSearch(searched),
    );
    expect(result).toEqual({ turns: [], found });
    expect(searched).toEqual([[question, "Sam's garden"]]);
    // One router check and one decision: nothing went to /tools.
    expect(urls.filter((url) => url.endsWith("/tools"))).toEqual([]);
    expect(urls).toHaveLength(2);
  });

  it("leaves the server alone where searching isn't on", async () => {
    const urls = stub(0.9, () => chat({ content: "SKIP" }));
    expect(await retrieve(question, conversation, [webTool], false)).toEqual({
      turns: [],
    });
    expect(urls).toHaveLength(1);
  });
});

describe("answerFromServer", () => {
  it("swaps the citation for a link", async () => {
    stub(0, () => chat({ content: "Sam's garden flooded [1]." }));
    const answer = await answerFromServer(question, found, serverSearch());
    expect(answer.responseText).toBe("Sam's garden flooded.");
    expect(answer.links).toContain(LINK);
  });

  /** Gives each reply in turn, and records what was sent. */
  const replies = (...contents: string[]) => {
    const sent: any[] = [];
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return chat({ content: contents[sent.length - 1] });
    }) as unknown as typeof fetch;
    return sent;
  };

  it("asks again when the author of a cited message isn't named", async () => {
    const sent = replies("Alex's garden flooded [1].", "Sam said so [1].");
    const answer = await answerFromServer(question, found, serverSearch());
    expect(answer.responseText).toBe("Sam said so.");
    expect(sent).toHaveLength(2);
    expect(sent[1].messages.at(-1).content).toContain(
      "[1] was written by Sam.",
    );
  });

  it.each(["Alex, definitely [1].", "Alex said so."])(
    "sends only links when the second try is no better: %s",
    async (second) => {
      const sent = replies("Alex's garden flooded [1].", second);
      const answer = await answerFromServer(question, found, serverSearch());
      expect(answer.responseText).not.toContain("Alex");
      expect(answer.links).toContain(LINK);
      expect(sent).toHaveLength(2);
    },
  );

  it("sends links, not a guess, when the big model is down", async () => {
    stub(0, () => new Response("busy", { status: 503 }));
    const answer = await answerFromServer(question, found, serverSearch());
    expect(answer.responseText).toContain("closest");
    expect(answer.links).toContain(LINK);
  });

  it("says so when nothing was found", async () => {
    const urls = stub(0, () => chat({ content: "made up" }));
    const answer = await answerFromServer(
      question,
      { messages: [], excerpts: "", closest: [] },
      serverSearch(),
    );
    expect(answer.responseText).toContain("couldn't find");
    expect(urls).toEqual([]);
  });
});

describe("buildRetrievalPrompt", () => {
  it("mentions the server search only where it's on offer", () => {
    const at = new Date(0);
    expect(buildRetrievalPrompt(at)).not.toContain(SERVER_SEARCH_TOOL_NAME);
    expect(buildRetrievalPrompt(at, false, true)).toContain(
      SERVER_SEARCH_TOOL_NAME,
    );
  });
});
