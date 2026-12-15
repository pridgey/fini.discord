import { describe, expect, it } from "bun:test";
import {
  buildImageTask,
  parseNote,
  withImageNote,
} from "../../modules/aiChat/imageNote";

describe("buildImageTask", () => {
  // The point of the step: the vision model looks for what was asked.
  it("puts the user's message in the task", () => {
    expect(buildImageTask(" what does this sign say? ")).toContain(
      '"what does this sign say?"',
    );
  });

  // Answering directly, the model padded right answers with invented facts.
  it("limits the note to what is visible", () => {
    expect(buildImageTask("hi")).toContain("Describe only what is visible");
  });
});

describe("parseNote", () => {
  it("reads a well-formed note", () => {
    expect(
      parseNote('{"sees": "A red stop sign.", "answer": "It says STOP."}'),
    ).toEqual({ sees: "A red stop sign.", answer: "It says STOP." });
  });

  it("tolerates a code fence around the JSON", () => {
    expect(parseNote('```json\n{"sees": "A cat.", "answer": ""}\n```')).toEqual(
      { sees: "A cat.", answer: "" },
    );
  });

  // An empty or broken note means Gemma should look at the image instead.
  it.each(["", "not json", '{"answer": "five"}', '{"sees": "  "}'])(
    "rejects %p",
    (content) => {
      expect(parseNote(content)).toBeUndefined();
    },
  );

  it("treats a missing answer as no answer", () => {
    expect(parseNote('{"sees": "A dog."}')).toEqual({
      sees: "A dog.",
      answer: "",
    });
  });
});

describe("withImageNote", () => {
  it("keeps the message and adds what the image shows", () => {
    const text = withImageNote("what is this?", {
      sees: "The Eiffel Tower. ",
      answer: "",
    });

    expect(text).toStartWith("what is this?");
    expect(text).toContain("What it shows: The Eiffel Tower.]");
  });
});
