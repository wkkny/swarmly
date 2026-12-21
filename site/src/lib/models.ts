// Turns the raw model IDs that Claude Code and Codex record into display names. A model is
// often logged under several IDs (dated snapshots, Bedrock/Vertex/OpenRouter prefixes, context
// suffixes), so these names are also the key for adding up a user's usage per model.
// Unrecognized IDs are shown as recorded rather than guessed at.

const FAMILIES = new Set(["opus", "sonnet", "haiku", "fable"]);
const title = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

export function modelName(raw: unknown): string {
  if (typeof raw !== "string") return "Unknown model";
  const original = raw.trim();
  let id = original.toLowerCase();
  if (!id || id === "unknown" || id === "<synthetic>") return "Unknown model";

  id = id
    .replace(/^.*\//, "")                              // openrouter "anthropic/…", "openai/…"
    .replace(/^(?:[a-z]{2,6}\.)?anthropic\./, "")      // bedrock "us.anthropic.…", "anthropic.…"
    .replace(/\[[^\]]*\]$/, "")                        // context suffix "[1m]"
    .replace(/-v\d+(?::\d+)?$/, "")                    // bedrock "-v1:0"
    .replace(/(?:@|-)(?:\d{8}|\d{4}-\d{2}-\d{2})$/, "") // dated snapshot "-20250514", "@20250514"
    .replace(/-latest$/, "");

  // claude-opus-4-6, claude-sonnet-4, claude-haiku-4-5
  let m = id.match(/^claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?$/);
  if (m && FAMILIES.has(m[1])) return `${title(m[1])} ${m[2]}${m[3] ? "." + m[3] : ""}`;
  // claude-3-5-sonnet, claude-3-opus
  m = id.match(/^claude-(\d+)(?:[-.](\d{1,2}))?-([a-z]+)$/);
  if (m && FAMILIES.has(m[3])) return `${title(m[3])} ${m[1]}${m[2] ? "." + m[2] : ""}`;

  // gpt-6.3-astra, gpt-5-codex, gpt-5.1-codex-mini, gpt-4o
  m = id.match(/^gpt-(\d+(?:\.\d+)?[a-z]?)((?:-[a-z0-9]+)*)$/);
  if (m) {
    const rest = m[2].split("-").filter(Boolean).map((w) => (/^\d/.test(w) ? w : title(w)));
    return [`GPT-${m[1]}`, ...rest].join(" ");
  }
  // OpenAI reasoning models keep their lowercase names: o3, o4-mini, codex-mini
  if (/^o\d+(?:-[a-z]+)*$/.test(id) || /^codex-[a-z-]+$/.test(id)) return id;

  return original.length > 40 ? original.slice(0, 39) + "…" : original;
}

/** The model with the most tokens, after merging IDs that name the same model. */
export function topModel(models: { m: unknown; t: number | string }[]): string {
  const totals = new Map<string, number>();
  for (const { m, t } of models) {
    const name = modelName(m);
    totals.set(name, (totals.get(name) ?? 0) + Number(t));
  }
  let best = "Unknown model", most = -1;
  for (const [name, t] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
    if (t > most) [best, most] = [name, t];
  }
  return best;
}
