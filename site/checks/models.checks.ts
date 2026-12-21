import { expect, test } from "vitest";
import { modelName, topModel } from "@/lib/models";

test("model IDs from Claude Code and Codex get correct names", () => {
  const cases: [string, string][] = [
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-sonnet-5-5", "Sonnet 5.5"],
    ["claude-haiku-5-5", "Haiku 5.5"],
    ["claude-fable-5-2", "Fable 5.2"],
    ["claude-sonnet-4-6", "Sonnet 4.6"],
    ["claude-opus-4-6[1m]", "Opus 4.6"],
    ["claude-opus-4-20250514", "Opus 4"],
    ["claude-sonnet-4-5-20250929", "Sonnet 4.5"],
    ["claude-3-5-sonnet-20241022", "Sonnet 3.5"],
    ["claude-3-opus-latest", "Opus 3"],
    ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "Sonnet 4.5"],
    ["claude-opus-4-1@20250805", "Opus 4.1"],
    ["anthropic/claude-haiku-4.5", "Haiku 4.5"],
    ["gpt-6.3-astra", "GPT-6.3 Astra"],
    ["gpt-6.2-sol", "GPT-6.2 Sol"],
    ["gpt-6.1-terra", "GPT-6.1 Terra"],
    ["gpt-5-codex", "GPT-5 Codex"],
    ["gpt-5.1-codex-mini", "GPT-5.1 Codex Mini"],
    ["gpt-4o", "GPT-4o"],
    ["gpt-5-2025-08-07", "GPT-5"],
    ["o4-mini", "o4-mini"],
    ["codex-mini-latest", "codex-mini"],
    ["unknown", "Unknown model"],
    ["<synthetic>", "Unknown model"],
    ["", "Unknown model"],
    ["kimi-k2", "kimi-k2"],
  ];
  for (const [raw, name] of cases) expect([raw, modelName(raw)]).toEqual([raw, name]);
});

test("top model merges IDs for the same model", () => {
  expect(topModel([
    { m: "gpt-6.3-astra", t: "500" },
    { m: "claude-sonnet-4-5", t: "300" },
    { m: "claude-sonnet-4-5-20250929", t: "300" },
  ])).toBe("Sonnet 4.5");
  expect(topModel([])).toBe("Unknown model");
});
