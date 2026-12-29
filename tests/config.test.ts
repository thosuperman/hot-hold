import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("settings", () => {
  const production = { NODE_ENV: "production", WS_AUTH_SECRET: "a-long-random-value" };

  it("accepts either name for the model key", () => {
    expect(loadConfig({ CLAUDE_API_KEY: "a" }).ANTHROPIC_API_KEY).toBe("a");
    expect(loadConfig({ ANTHROPIC_API_KEY: "b", CLAUDE_API_KEY: "a" }).ANTHROPIC_API_KEY).toBe("b");
    expect(loadConfig({ ANTHROPIC_API_KEY: "", CLAUDE_API_KEY: "a" }).ANTHROPIC_API_KEY).toBe("a");
  });

  it("refuses unsafe or incomplete production settings", () => {
    expect(() => loadConfig(production)).not.toThrow();
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/WS_AUTH_SECRET/);
    expect(() => loadConfig({ ...production, VALIDATE_TWILIO_SIGNATURE: "false" })).toThrow(/SIGNATURE/);
    expect(() => loadConfig({ ...production, LLM_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY/);
  });
});
