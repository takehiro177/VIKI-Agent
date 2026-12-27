/**
 * `withoutVoiceTag`: the pure strip App.tsx's voice-turn reuse sites
 * (ArrowUp recall, Retry's fill, Edit in a new chat) apply to `rejoinPrompt`'s text before it
 * reaches the message box, so a typed Send never carries the spoken-answer request.
 */
import { describe, expect, test } from "vitest";
import { withSpokenAnswerRequest } from "./spokenAnswer";
import { sentWords, withoutVoiceTag } from "./voiceRecall";

describe("withoutVoiceTag", () => {
  test("strips a voice turn's request", () => {
    expect(withoutVoiceTag(withSpokenAnswerRequest("buy milk"))).toBe("buy milk");
  });

  test("leaves a typed turn's text unchanged", () => {
    expect(withoutVoiceTag("buy milk")).toBe("buy milk");
  });

  test("sentWords also leaves out the folders the app names after the message", () => {
    const folders = JSON.stringify({ primary_cwd: "/a", additional_folders: ["/b"] });
    const block = `\nSelected projects for this conversation:\n${folders}\nNative permissions govern access to these folders.`;
    expect(sentWords(withSpokenAnswerRequest("buy milk") + block)).toBe("buy milk");
    expect(sentWords(`buy milk${block}`)).toBe("buy milk");
    expect(sentWords(block.slice(1))).toBe(""); // a picture sent with no words
    expect(sentWords(`buy milk${block} and eggs`)).toBe(`buy milk${block} and eggs`);
  });
});
