// Claude models offered in Settings, with first-party API prices (USD per million tokens).
export const CLAUDE_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5: best quality", input: 4, output: 20, serverFallback: true },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5: balanced", input: 2, output: 10, serverFallback: true },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5: lowest cost", input: 0.1, output: 0.5, serverFallback: false },
] as const;

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

export function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const m = CLAUDE_MODELS.find((x) => x.id === model);
  if (!m) return 0; // non-Claude providers: cost unknown (often free tier)
  return (inputTokens * m.input + outputTokens * m.output) / 1_000_000;
}
