import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Tx } from "../db";
import { env } from "../env";
import { decryptJson } from "../crypto";
import { CLAUDE_MODELS, DEFAULT_CLAUDE_MODEL, estimateCost } from "./models";

export class AiNotConfiguredError extends Error {
  constructor() {
    super("No AI provider is connected. Add a Claude API key or a free OpenAI-compatible provider on the Integrations page.");
  }
}

export type AiConfig =
  | { provider: "anthropic"; apiKey: string; model: string }
  | { provider: "openai_compat"; apiKey: string; baseUrl: string; model: string };

export async function getAiConfig(tx: Tx, userId: string): Promise<AiConfig | null> {
  const rows = await tx<{ provider: string; status: string; config: Record<string, string>; secrets_enc: string | null }[]>`
    select provider, status, config, secrets_enc from integrations
    where user_id = ${userId} and provider in ('anthropic','openai_compat') and status = 'connected'`;
  const [settings] = await tx<{ ai_model: string }[]>`select ai_model from settings where user_id = ${userId}`;
  const anth = rows.find((r) => r.provider === "anthropic");
  const anthKey = anth ? decryptJson<{ apiKey: string }>(anth.secrets_enc)?.apiKey : env.ANTHROPIC_API_KEY;
  if (anthKey) {
    const chosen = settings?.ai_model && CLAUDE_MODELS.some((m) => m.id === settings.ai_model) ? settings.ai_model : DEFAULT_CLAUDE_MODEL;
    return { provider: "anthropic", apiKey: anthKey, model: chosen };
  }
  const oc = rows.find((r) => r.provider === "openai_compat");
  if (oc) {
    const s = decryptJson<{ apiKey: string }>(oc.secrets_enc);
    return { provider: "openai_compat", apiKey: s?.apiKey ?? "", baseUrl: oc.config.baseUrl, model: oc.config.model };
  }
  return null;
}

/** Make a zod-generated JSON schema acceptable to structured-output APIs. */
export function toStrictSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: "draft-2020-12" }) as Record<string, unknown>;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (["$schema", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "pattern", "format"].includes(k)) continue;
      out[k] = walk(v);
    }
    if (out.type === "object") {
      out.additionalProperties = false;
      if (out.properties) out.required = Object.keys(out.properties as object);
    }
    return out;
  };
  return walk(js) as Record<string, unknown>;
}

export type AiJsonRequest<T extends z.ZodType> = {
  purpose: string;
  system: string;
  prompt: string;
  schema: T;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
};

/** One AI call that must return JSON matching `schema`. Usage and estimated cost are recorded. */
export async function aiJson<T extends z.ZodType>(tx: Tx, userId: string, req: AiJsonRequest<T>): Promise<z.infer<T>> {
  const cfg = await getAiConfig(tx, userId);
  if (!cfg) throw new AiNotConfiguredError();
  const { text, inputTokens, outputTokens, model } =
    cfg.provider === "anthropic" ? await callAnthropic(cfg, req) : await callOpenAiCompat(cfg, req);
  await tx`insert into ai_usage (user_id, provider, model, purpose, input_tokens, output_tokens, cost_usd)
    values (${userId}, ${cfg.provider}, ${model}, ${req.purpose}, ${inputTokens}, ${outputTokens}, ${estimateCost(model, inputTokens, outputTokens)})`;
  return parseJson(text, req.schema);
}

export function parseJson<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const raw = JSON.parse(start >= 0 ? cleaned.slice(start, end + 1) : cleaned);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`The AI returned data in an unexpected shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

async function callAnthropic(cfg: Extract<AiConfig, { provider: "anthropic" }>, req: AiJsonRequest<z.ZodType>) {
  const client = new Anthropic({ apiKey: cfg.apiKey, maxRetries: 3 });
  const model = CLAUDE_MODELS.find((m) => m.id === cfg.model);
  const params = {
    model: cfg.model,
    max_tokens: req.maxTokens ?? 16000,
    system: req.system,
    messages: [{ role: "user" as const, content: req.prompt }],
    output_config: {
      effort: req.effort ?? "medium",
      format: { type: "json_schema" as const, schema: toStrictSchema(req.schema) },
    },
    // On a safety decline, let the API retry on a suitable fallback model inside the same call.
    ...(model?.serverFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
  };
  const stream = client.beta.messages.stream(params as never);
  const res = await stream.finalMessage();
  if (res.stop_reason === "refusal") throw new Error("The AI model declined this request.");
  if (res.stop_reason === "max_tokens") throw new Error("The AI response was cut off (output limit reached).");
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return { text, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens, model: res.model };
}

async function callOpenAiCompat(cfg: Extract<AiConfig, { provider: "openai_compat" }>, req: AiJsonRequest<z.ZodType>) {
  const schemaText = JSON.stringify(toStrictSchema(req.schema));
  // Free tiers (e.g. Gemini) often answer 429 "too many requests" or 503 "overloaded": wait and try again.
  let res!: Response;
  for (let attempt = 1; ; attempt++) {
    res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `${req.system}\n\nRespond with a single JSON object that matches this JSON Schema exactly:\n${schemaText}` },
          { role: "user", content: req.prompt },
        ],
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (res.ok || ![429, 500, 502, 503, 504].includes(res.status) || attempt >= 4) break;
    const retryAfter = Number(res.headers.get("retry-after"));
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, Math.min(90, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 10 * 3 ** (attempt - 1)) * 1000));
  }
  if (!res.ok) throw new Error(`AI provider error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  return {
    text: data.choices?.[0]?.message?.content ?? "",
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
    model: cfg.model,
  };
}

/** Quick connectivity check used by the Integrations page. */
export async function testAiConfig(cfg: AiConfig): Promise<string> {
  const schema = z.object({ ok: z.boolean() });
  const req = { purpose: "test", system: "You are a connectivity test.", prompt: 'Return {"ok": true}.', schema, effort: "low" as const, maxTokens: 2000 };
  const r = cfg.provider === "anthropic" ? await callAnthropic(cfg, req) : await callOpenAiCompat(cfg, req);
  parseJson(r.text, schema);
  return r.model;
}
