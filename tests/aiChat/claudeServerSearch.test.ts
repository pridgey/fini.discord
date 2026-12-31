import { describe, expect, test } from "bun:test";
import { CHAT_MODELS } from "../../modules/aiChat/chatModel";
import { SERVER_SEARCH_ELSEWHERE } from "../../modules/aiChat/systemPrompt";

describe("telling Claude chat where the server search is", () => {
  test("names the real command and models to switch between", async () => {
    const { data } = await import("../../commands/chat-config.command");
    expect(SERVER_SEARCH_ELSEWHERE).toContain(`/${data.name}`);
    expect(data.options.map((option) => option.toJSON().name)).toContain(
      "model",
    );
    for (const model of CHAT_MODELS) {
      expect(SERVER_SEARCH_ELSEWHERE).toContain(model);
    }
  });

  test("Claude is told about the search but never runs it", async () => {
    const source = await Bun.file(
      new URL("../../modules/aiChat/converseWithClaude.ts", import.meta.url)
        .pathname,
    ).text();
    expect(source).toContain(
      "if (serverSearch) systemPrompt.push(SERVER_SEARCH_ELSEWHERE)",
    );
    expect(source).not.toMatch(/serverSearch[.?[]/);
  });
});
