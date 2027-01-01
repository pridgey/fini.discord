import { describe, expect, it } from "bun:test";
import { findOwned, findSpeakers } from "../../modules/serverSearch/speakers";

const people = [
  { id: "1", name: "Sam" },
  { id: "1", name: "Captain Bird" },
  { id: "2", name: "Robin" },
  { id: "3", name: "¥0$|-|1" },
];
const speakers = (question: string) => findSpeakers(question, people).ids;

describe("findSpeakers", () => {
  it.each([
    ["when did Sam last talk about boats?", ["1"]],
    ["what did captain bird say about boats", ["1"]],
    ["has @Robin ever mentioned boats?", ["2"]],
    ["when was the last time Sam posted a boat?", ["1"]],
    ["find what Robin said about Sam", ["2"]],
    ["what does Robin think of Sam's boat?", ["2"]],
    ["did Sam or Robin ever talk about boats?", ["1", "2"]],
    ["what did <@77> say about boats?", ["77"]],
    ["what was Sam talking about?", ["1"]],
  ])("finds who is meant to have said it: %s", (question, ids) => {
    expect(speakers(question)).toEqual(ids);
  });

  it.each([
    "how's Sam's boat doing?",
    "who told Sam about the boat?",
    "what did people say about Sam?",
    "what was Sam told about the boat?",
    "has Sam been asked about the boat?",
    "did Sam ever buy the boat Robin mentioned?",
    "what did Sam's brother say?",
    "what did Samantha say?",
    "who said Sam talked about boats?",
  ])("searches everyone otherwise: %s", (question) => {
    expect(findSpeakers(question, people)).toEqual({
      ids: [],
      topic: question,
    });
  });

  it("takes the name out of what is searched for", () => {
    expect(
      findSpeakers("when did Sam last talk about boats?", people).topic,
    ).toBe("when did they last talk about boats?");
  });
});

describe("findOwned", () => {
  it("finds whose thing it is, under every name they have", () => {
    expect(findOwned("how's Captain Bird's boat doing?", people)).toEqual({
      ids: ["1"],
      names: ["Sam", "Captain Bird"],
      thing: "boat doing",
    });
  });

  it.each([
    "who bought Sam's boat?",
    "did Sam buy a boat?",
    "how's Samantha's boat?",
  ])("leaves the rest alone: %s", (question) => {
    expect(findOwned(question, people)).toBeUndefined();
  });
});
