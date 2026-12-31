import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  extractCitations,
  formatLinks,
} from "../../modules/serverSearch/answer";
import {
  readableText,
  snowflakeAt,
  snowflakeTime,
  toStoredMessage,
} from "../../modules/serverSearch/chunks";
import { applyEvent } from "../../modules/serverSearch/live";
import {
  buildExcerpts,
  keywords,
  takeMessages,
} from "../../modules/serverSearch/search";
import { SearchStore } from "../../modules/serverSearch/store";
import type {
  RawMessage,
  StoredMessage,
} from "../../modules/serverSearch/types";

const raw = (over: Partial<RawMessage> = {}): RawMessage => ({
  id: "1",
  channel_id: "c1",
  type: 0,
  content: "hello there",
  timestamp: "2026-01-02T03:04:05.000Z",
  author: { id: "u1", username: "sam" },
  ...over,
});

const stored = (id: string, over: Partial<StoredMessage> = {}) => ({
  id,
  guildId: "g1",
  channelId: "c1",
  authorId: "u1",
  replyToId: null,
  ts: Number(id) * 1000,
  text: `text ${id}`,
  ...over,
});

const nameOf = (id: string) => (id === "u1" ? "Sam" : "Robin");

describe("toStoredMessage", () => {
  it("keeps what people write, noting who a reply was to", () => {
    expect(
      toStoredMessage(
        raw({
          type: 19,
          referenced_message: { author: { id: "u2", username: "robin" } },
        }),
        "g1",
      ),
    ).toMatchObject({ authorId: "u1", replyToId: "u2", text: "hello there" });
  });

  it.each([
    ["bots", { author: { id: "b", username: "bot", bot: true } }],
    ["webhooks", { webhook_id: "w" }],
    ["posts with no text", { content: " " }],
    ["join notices", { type: 7 }],
    ["questions to Fini", { content: "Hey Fini who said hello?" }],
  ])("skips %s", (_, over) => {
    expect(toStoredMessage(raw(over), "g1")).toBeNull();
  });
});

describe("readableText", () => {
  it("shows names in place of Discord's markup, leaving nothing to ping", () => {
    expect(
      readableText("<@!u> <@12> <:wave:34> <@&56> https://a.b/c", nameOf),
    ).toBe("<@!u> @Robin :wave:  [link]");
  });
});

describe("snowflakes", () => {
  it("round trips a time", () => {
    const ts = Date.parse("2026-01-02T03:04:05.000Z");
    expect(snowflakeTime(snowflakeAt(ts))).toBe(ts);
  });
});

describe("keywords", () => {
  it("drops filler and adds the name behind a nickname", () => {
    expect(
      keywords("How's Bobby's garden doing?", [
        { nickname: "bobby", name: "robin_h" },
      ]),
    ).toEqual(["bobby", "robin_h", "garden"]);
  });
});

describe("buildExcerpts", () => {
  it("numbers messages in time order, without repeating an overlap", () => {
    const all = ["1", "2", "3"].map((id) => stored(id));
    const byIds = (ids: string[]) => all.filter(({ id }) => ids.includes(id));
    const { messages, excerpts } = buildExcerpts(
      [
        { id: 2, channelId: "c1", messageIds: ["2", "3"] },
        { id: 1, channelId: "c1", messageIds: ["1", "2"] },
      ],
      { byIds },
      nameOf,
    );

    expect(messages.map(({ id }) => id)).toEqual(["1", "2", "3"]);
    expect(excerpts).toContain("[3] Sam: text 3");
    expect(excerpts.match(/text 2/g)).toHaveLength(1);
  });
});

describe("takeMessages", () => {
  it("counts messages, so one-line pieces don't use up the room", () => {
    const pieces = [["1"], ["2"], ["3", "4", "5"], ["6"]].map(
      (messageIds, id) => ({ id, channelId: "c1", messageIds }),
    );
    expect(takeMessages(pieces, 4).map(({ id }) => id)).toEqual([0, 1, 2]);
  });
});

describe("extractCitations", () => {
  const messages = ["1", "2", "3"].map((id) => stored(id));

  it("takes out the markers and returns what they named, once each", () => {
    const { text, cited } = extractCitations(
      "Sam asked that [2], twice [1, 2].",
      messages,
    );
    expect(text).toBe("Sam asked that, twice.");
    expect(cited.map(({ id }) => id)).toEqual(["2", "1"]);
  });

  it("leaves no stray commas from a run of markers", () => {
    const { text, cited } = extractCitations("Yes [1], [2] [3].", messages);
    expect(text).toBe("Yes.");
    expect(cited).toHaveLength(3);
  });

  it("ignores a number that wasn't one of the messages", () => {
    expect(extractCitations("Nope [9].", messages)).toEqual({
      text: "Nope.",
      cited: [],
    });
  });
});

describe("formatLinks", () => {
  it("links straight to the message", () => {
    expect(formatLinks([stored("7")], nameOf)).toEndWith(
      "https://discord.com/channels/g1/c1/7",
    );
  });
});

describe("applyEvent", () => {
  const enabled = "g1";
  const before = process.env.SERVER_SEARCH_GUILD_IDS;
  beforeAll(() => {
    process.env.SERVER_SEARCH_GUILD_IDS = enabled;
  });
  afterAll(() => {
    if (before === undefined) delete process.env.SERVER_SEARCH_GUILD_IDS;
    else process.env.SERVER_SEARCH_GUILD_IDS = before;
  });

  const open = () => ({ parentId: null });

  it("adds, edits and deletes", () => {
    const store = new SearchStore(":memory:");
    const send = (t: string, d: object) =>
      applyEvent({ t, d: { guild_id: enabled, ...d } }, store, open);
    const text = () => store.byIds(["1"])[0]?.text;

    send("MESSAGE_CREATE", raw());
    expect(text()).toBe("hello there");
    send("MESSAGE_UPDATE", raw({ content: "changed" }));
    expect(text()).toBe("changed");
    send("MESSAGE_UPDATE", { id: "1", channel_id: "c1" });
    expect(text()).toBe("changed");
    send("MESSAGE_DELETE", { id: "1", channel_id: "c1" });
    expect(text()).toBeUndefined();
  });

  it("stores nothing from private channels or other servers", () => {
    const store = new SearchStore(":memory:");
    applyEvent(
      { t: "MESSAGE_CREATE", d: { ...raw(), guild_id: enabled } },
      store,
      () => undefined,
    );
    applyEvent(
      { t: "MESSAGE_CREATE", d: { ...raw(), guild_id: "elsewhere" } },
      store,
      open,
    );
    expect(store.byIds(["1"])).toEqual([]);
  });
});
