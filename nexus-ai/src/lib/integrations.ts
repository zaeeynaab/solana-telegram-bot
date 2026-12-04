import type { Tx } from "./db";
import { decryptJson, encryptJson } from "./crypto";
import { env } from "./env";

export const PROVIDERS = ["anthropic", "openai_compat", "tavily", "brave", "gmail", "telegram", "whatsapp", "x"] as const;
export type Provider = (typeof PROVIDERS)[number];

export type IntegrationRow = {
  id: string; provider: Provider; status: string; account_label: string; config: Record<string, string>;
  secrets_enc: string | null; last_error: string | null; connected_at: Date | null; last_checked_at: Date | null;
};

export async function getIntegration(tx: Tx, userId: string, provider: Provider) {
  const [row] = await tx<IntegrationRow[]>`select * from integrations where user_id = ${userId} and provider = ${provider}`;
  if (!row) return null;
  return { ...row, secrets: decryptJson<Record<string, string>>(row.secrets_enc) ?? {} };
}

export async function saveIntegration(tx: Tx, userId: string, provider: Provider, data: {
  status: string; account_label?: string; config?: Record<string, unknown>; secrets?: Record<string, unknown> | null; last_error?: string | null;
}) {
  const enc = data.secrets === undefined ? undefined : data.secrets ? encryptJson(data.secrets) : null;
  await tx`
    insert into integrations (user_id, provider, status, account_label, config, secrets_enc, last_error, connected_at, last_checked_at)
    values (${userId}, ${provider}, ${data.status}, ${data.account_label ?? ""}, ${tx.json((data.config ?? {}) as never)}, ${enc ?? null},
      ${data.last_error ?? null}, ${data.status === "connected" ? new Date() : null}, now())
    on conflict (user_id, provider) do update set
      status = excluded.status,
      account_label = case when ${data.account_label === undefined} then integrations.account_label else excluded.account_label end,
      config = case when ${data.config === undefined} then integrations.config else excluded.config end,
      secrets_enc = case when ${enc === undefined} then integrations.secrets_enc else excluded.secrets_enc end,
      last_error = excluded.last_error,
      connected_at = case when excluded.status = 'connected' then coalesce(integrations.connected_at, now()) else integrations.connected_at end,
      last_checked_at = now()`;
}

/** Search API key: user's saved key first, then the server-wide env fallback. */
export async function getSearchConfig(tx: Tx, userId: string): Promise<{ provider: "tavily" | "brave"; apiKey: string } | null> {
  for (const p of ["tavily", "brave"] as const) {
    const i = await getIntegration(tx, userId, p);
    if (i?.status === "connected" && i.secrets.apiKey) return { provider: p, apiKey: i.secrets.apiKey };
  }
  if (env.TAVILY_API_KEY) return { provider: "tavily", apiKey: env.TAVILY_API_KEY };
  if (env.BRAVE_API_KEY) return { provider: "brave", apiKey: env.BRAVE_API_KEY };
  return null;
}
