import { beforeEach, describe, expect, it } from "bun:test";
import { normalize } from "../../modules/serverSearch/embed";
import { SearchStore } from "../../modules/serverSearch/store";
import type { StoredMessage } from "../../modules/serverSearch/types";

const GUILD = "g1";
const MINUTE = 60_000;

const message = (
  id: number,
  text: string,
  over: Partial<StoredMessage> = {},
): StoredMessage => ({
  id: String(id),
  guildId: GUILD,
  channelId: "c1",
  authorId: "u1",
  replyToId: null,
  ts: id * MINUTE,
  text,
  ...over,
});

let store: SearchStore;
const find = (word: string, channels = ["c1"]) =>
  store.matching([word], channels, 10).map((chunk) => chunk.messageIds);

beforeEach(() => {
  store = new SearchStore(":memory:");
  for (const id of ["u1", "u2"]) {
    store.rememberUser(GUILD, { id, username: `name-${id}` });
  }
  store.rememberChannel(GUILD, "c1", null);
});

describe("SearchStore", () => {
  it("groups a conversation, and splits at a quiet spell", () => {
    store.save([message(1, "apple"), message(2, "pear"), message(90, "plum")]);

    expect(find("apple")).toEqual([["1", "2"]]);
    expect(find("plum")).toEqual([["90"]]);
  });

  it("joins two conversations when a message lands between them", () => {
    store.save([message(1, "apple"), message(50, "plum")]);
    expect(find("apple")).toEqual([["1"]]);

    store.save([message(25, "pear")]);
    expect(find("apple")).toEqual([["1", "25", "50"]]);
  });

  it("splits a conversation when the message holding it together is deleted", () => {
    store.save([message(1, "apple"), message(25, "pear"), message(50, "plum")]);
    store.remove(["25"]);

    expect(find("apple")).toEqual([["1"]]);
    expect(find("plum")).toEqual([["50"]]);
    expect(find("pear")).toEqual([]);
  });

  it("gives the same pieces whichever order messages arrive in", () => {
    const all = Array.from({ length: 23 }, (_, i) => message(i + 1, "apple"));
    store.save(all);
    const together = find("apple").sort();

    store = new SearchStore(":memory:");
    for (const one of all.toReversed()) store.save([one]);
    expect(find("apple").sort()).toEqual(together);
  });

  it("replaces an edited message's text", () => {
    store.save([message(1, "apple")]);
    store.save([message(1, "pear")]);

    expect(find("apple")).toEqual([]);
    expect(find("pear")).toEqual([["1"]]);
  });

  it("keeps the vectors of pieces that didn't change", () => {
    store.save(Array.from({ length: 8 }, (_, i) => message(i + 1, "apple")));
    const [{ id, text }] = store.waiting(10);
    store.setVector(id, text, normalize([1, 0]));

    store.save([message(9, "pear")]);
    expect(store.waiting(10).map((chunk) => chunk.text)).toEqual([
      expect.stringContaining("pear"),
    ]);
  });

  it("only searches the channels it is given", () => {
    store.save([message(1, "apple", { channelId: "secret" })]);
    const [{ id, text }] = store.waiting(1);
    store.setVector(id, text, normalize([1, 0]));

    expect(find("apple")).toEqual([]);
    expect(store.nearest(normalize([1, 0]), ["c1"], 5)).toEqual([]);
    expect(store.nearest(normalize([1, 0]), ["secret"], 5)).toHaveLength(1);
  });

  it("keeps servers apart: channels, people and opt-outs", () => {
    const store = new SearchStore(":memory:");
    for (const guildId of ["a", "b"]) {
      store.rememberChannel(guildId, `channel-${guildId}`, null);
      store.rememberUser(guildId, { id: "u", username: `sam-${guildId}` });
      store.save([
        {
          id: `m-${guildId}`,
          guildId,
          channelId: `channel-${guildId}`,
          authorId: "u",
          replyToId: null,
          ts: 1_000,
          text: "sourdough",
        },
      ]);
    }

    const inA = store.channels("a").map(({ id }) => id);
    expect(
      store.matching(["sourdough"], inA, 9).flatMap((c) => c.messageIds),
    ).toEqual(["m-a"]);
    expect(store.memberNames("a")).toEqual(["sam-a"]);

    store.optOut("a", "u");
    expect(store.countMessages("a").count).toBe(0);
    expect(store.countMessages("b").count).toBe(1);
    expect(store.hasOptedOut("b", "u")).toBe(false);
  });

  it("orders by closeness of meaning", () => {
    store.save([message(1, "apple"), message(90, "plum")]);
    for (const { id, text } of store.waiting(10)) {
      store.setVector(
        id,
        text,
        normalize(text.includes("plum") ? [1, 1] : [1, 0]),
      );
    }
    expect(
      store
        .nearest(normalize([0, 1]), ["c1"], 5)
        .map((chunk) => chunk.messageIds),
    ).toEqual([["90"], ["1"]]);
  });

  it("can be limited to conversations someone wrote in", () => {
    store.save([
      message(1, "apple"),
      message(90, "apple", { authorId: "u2" }),
      message(91, "pie"),
    ]);
    for (const { id, text } of store.waiting(10)) {
      store.setVector(id, text, normalize([1, 0]));
    }
    const ids = (chunks: { messageIds: string[] }[]) =>
      chunks.map(({ messageIds }) => messageIds);

    expect(ids(store.matching(["apple"], ["c1"], 5, ["u2"]))).toEqual([
      ["90", "91"],
    ]);
    expect(ids(store.nearest(normalize([1, 0]), ["c1"], 5, 0, ["u2"]))).toEqual(
      [["90", "91"]],
    );
    expect(store.matching(["apple"], ["c1"], 5, [])).toHaveLength(2);
  });

  it("deletes everything from someone who opts out, and stores no more", () => {
    store.save([message(1, "apple", { authorId: "u2" }), message(2, "pear")]);

    expect(store.optOut(GUILD, "u2")).toBe(1);
    expect(find("apple")).toEqual([]);
    expect(find("pear")).toEqual([["2"]]);

    store.save([message(3, "apple", { authorId: "u2" })]);
    expect(find("apple")).toEqual([]);

    store.optIn(GUILD, "u2");
    store.save([message(4, "apple", { authorId: "u2" })]);
    expect(find("apple")).toHaveLength(1);
  });

  it("goes by the account name, keeping a readable nickname as another", () => {
    const robin = { id: "u3", username: "robin_h", global_name: "Robin" };
    store.rememberUser(GUILD, robin, "Captain Bird");
    expect(store.namesIn(GUILD)("u3")).toBe("Robin");
    expect(store.nicknames(GUILD)).toEqual([
      { nickname: "Captain Bird", name: "Robin" },
    ]);

    store.rememberUser(GUILD, robin, "~*|2*~");
    expect(store.nicknames(GUILD)).toEqual([]);
  });

  it("forgets a channel and its threads", () => {
    store.rememberChannel(GUILD, "thread", "c1");
    store.save([
      message(1, "apple"),
      message(2, "pear", { channelId: "thread" }),
    ]);
    store.removeChannel("c1");

    expect(store.countMessages(GUILD).count).toBe(0);
    expect(store.channels(GUILD)).toEqual([]);
    expect(find("pear", ["c1", "thread"])).toEqual([]);
  });
});
