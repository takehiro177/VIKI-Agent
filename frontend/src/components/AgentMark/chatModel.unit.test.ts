import { describe, expect, test } from "vitest";
import type { ModelOption } from "../../protocol";
import { connectionName, isConnectionModel, runsOn } from "./chatModel";

const MODEL_REF = "viki-llm/0f8fad5b-d9cb-469f-a165-70867728950e/qwen3-coder";
const CONNECTIONS = [{ model_ref: MODEL_REF, name: "Local Qwen", model: "qwen3-coder" }];
const MODELS: ModelOption[] = [
  { value: "default", label: "Default", description: "" },
  { value: "sonnet", label: "Sonnet", description: "" },
];

describe("isConnectionModel", () => {
  test("only viki-llm/ models are saved connections", () => {
    expect(isConnectionModel(MODEL_REF)).toBe(true);
    expect(isConnectionModel("sonnet")).toBe(false);
    expect(isConnectionModel("claude-opus-5[1m]")).toBe(false);
  });
});

describe("connectionName", () => {
  test("the listed connection's name, else null", () => {
    expect(connectionName(MODEL_REF, CONNECTIONS)).toBe("Local Qwen");
    expect(connectionName(MODEL_REF, [])).toBeNull();
  });
});

describe("runsOn", () => {
  test("names Claude as Powered by Claude, with the model menu's label and the effort", () => {
    expect(runsOn("sonnet", "low", MODELS, [])).toBe("Powered by Claude · Sonnet · low");
  });

  test("falls back to the model id when the menu has no label, and leaves out an empty effort", () => {
    expect(runsOn("claude-opus-5[1m]", "", MODELS, [])).toBe(
      "Powered by Claude · claude-opus-5[1m]",
    );
    expect(runsOn("sonnet", "high", undefined, [])).toBe("Powered by Claude · sonnet · high");
  });

  test("a saved connection reads as its name and model, never as Claude", () => {
    expect(runsOn(MODEL_REF, "low", MODELS, CONNECTIONS)).toBe("Local Qwen · qwen3-coder");
    expect(runsOn(MODEL_REF, "low", MODELS, [])).toBe("qwen3-coder");
  });
});
