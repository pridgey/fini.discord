import { describe, expect, it } from "bun:test";
import {
  foldSystemTurns,
  forAnswer,
  forRetrieval,
  isSkip,
} from "../../modules/aiChat/converseWithLlama";

describe("isSkip", () => {
  // The retrieval pass is asked for one exact word, and a 2B model will not
  // always give one. Reading these as anything other than "no search needed"
  // would force a pointless web search on every piece of small talk.
  it.each(["SKIP", "skip", " SKIP ", "SKIP.", "skip - no search needed", ""])(
    "reads %p as a refusal to search",
    (content) => {
      expect(isSkip(content)).toBe(true);
    },
  );

  // The other half: prose that is neither a tool call nor a skip means the
  // model ignored the protocol and started answering, which is what triggers
  // the forced retry.
  it.each([
    "chatplats.com is a platform focused on anonymous feedback collection.",
    "I'll check the waters for the latest intel on that site for ye.",
    "I do not have specific, up-to-date information about that website.",
  ])("reads %p as ignoring the protocol", (content) => {
    expect(isSkip(content)).toBe(false);
  });
});

describe("forRetrieval", () => {
  const long = (n: number) => "x".repeat(n);

  it("keeps the newest turn whole, because that is the question", () => {
    const result = forRetrieval([
      { role: "user", content: long(500) },
      { role: "user", content: long(500) },
    ]);

    expect(result.at(-1)?.content).toHaveLength(500);
  });

  it("trims older turns to a topic-sized excerpt", () => {
    const result = forRetrieval([
      { role: "assistant", content: long(500) },
      { role: "user", content: "tell me more" },
    ]);

    expect((result[0].content as string).length).toBeLessThan(500);
    expect(result[0].content).toEndWith("...");
  });

  it("leaves short turns untouched", () => {
    const result = forRetrieval([
      { role: "assistant", content: "Aye, that be a research tool." },
      { role: "user", content: "tell me more" },
    ]);

    expect(result[0].content).toBe("Aye, that be a research tool.");
  });

  it("only keeps the most recent turns", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      role: "user" as const,
      content: `turn ${i}`,
    }));

    const result = forRetrieval(many);

    expect(result.length).toBeLessThan(many.length);
    expect(result.at(-1)?.content).toBe("turn 29");
  });

  // Deciding blind, the model searched "Japanese character in image" for a
  // photo of a character drawn in sauce. The newest turn keeps its picture.
  it("keeps the image on the newest turn", () => {
    const newest = {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "what is this?" },
        {
          type: "image_url" as const,
          image_url: { url: "data:image/png;base64,AAA" },
        },
      ],
    };

    const result = forRetrieval([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      newest,
    ]);

    expect(result.at(-1)).toEqual(newest);
  });

  // An older image would be a second pass through the projector for a
  // question that has already been answered.
  it("drops images from older turns but keeps the text beside them", () => {
    const result = forRetrieval([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AAA" },
          },
        ],
      },
      { role: "assistant", content: "A cat." },
      { role: "user", content: "what breed?" },
    ]);

    expect(result[0].content).toBe("what is this?");
  });

  it("preserves the role of every turn it keeps", () => {
    const result = forRetrieval([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "user", content: "what is example.com?" },
    ]);

    expect(result.map((turn) => turn.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
  });
});

describe("forAnswer", () => {
  const history = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? ("assistant" as const) : ("user" as const),
    content: `turn ${i}`,
  }));

  it("keeps the whole conversation for a text message", () => {
    const conversation = [
      ...history,
      { role: "user" as const, content: "and now?" },
    ];

    expect(forAnswer(conversation)).toEqual(conversation);
  });

  // A long history in front of a picture is what drew Gemma away from it.
  it("keeps only the last exchange before an image", () => {
    const image = {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "and this one?" },
        {
          type: "image_url" as const,
          image_url: { url: "data:image/png;base64,AAA" },
        },
      ],
    };

    expect(forAnswer([...history, image])).toEqual([
      { role: "user", content: "turn 8" },
      { role: "assistant", content: "turn 9" },
      image,
    ]);
  });
});

// Qwen's chat template turns a system turn after the conversation into a user
// message, which the model then answers as if the user had said it.
describe("foldSystemTurns", () => {
  it("moves a closing reminder into the opening system message", () => {
    const folded = foldSystemTurns([
      { role: "system", content: "You are Fini." },
      { role: "user", content: "continue" },
      { role: "system", content: "Plain text only." },
    ]);

    expect(folded).toEqual([
      { role: "system", content: "You are Fini.\n\nPlain text only." },
      { role: "user", content: "continue" },
    ]);
  });

  it("creates an opening system message when there wasn't one", () => {
    const folded = foldSystemTurns([
      { role: "user", content: "what is chatplats.com?" },
      { role: "system", content: "Decide whether to search." },
    ]);

    expect(folded[0]).toEqual({
      role: "system",
      content: "Decide whether to search.",
    });
    expect(folded).toHaveLength(2);
  });

  it("keeps the conversation in order", () => {
    const folded = foldSystemTurns([
      { role: "system", content: "a" },
      { role: "user", content: "1" },
      { role: "assistant", content: "2" },
      { role: "user", content: "3" },
      { role: "system", content: "b" },
    ]);

    expect(folded.map((turn) => turn.content)).toEqual([
      "a\n\nb",
      "1",
      "2",
      "3",
    ]);
  });

  it("leaves a request with no later system turns untouched", () => {
    const messages = [
      { role: "system" as const, content: "a" },
      { role: "user" as const, content: "1" },
    ];

    expect(foldSystemTurns(messages)).toBe(messages);
  });
});
