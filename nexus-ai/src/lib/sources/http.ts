import dns from "node:dns/promises";
import net from "node:net";
import { env } from "../env";

export const USER_AGENT = `NEXUS-AI-Research/0.1 (+${env.APP_URL})`;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.");
}

/** Refuse URLs that point at the server itself or a private network (SSRF protection). */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http(s) URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("Private host not allowed");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error("Private network address not allowed");
  return url;
}

export type FetchedPage = { url: string; status: number; contentType: string; body: string };

/** Fetch a public page with a timeout, size cap and manual (re-checked) redirects. */
export async function fetchPublic(raw: string, opts: { maxBytes?: number; timeoutMs?: number; accept?: string } = {}): Promise<FetchedPage> {
  let current = raw;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": USER_AGENT, accept: opts.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, current).toString();
      continue;
    }
    const max = opts.maxBytes ?? 1_500_000;
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); break; }
      chunks.push(value);
    }
    return { url: current, status: res.status, contentType: res.headers.get("content-type") ?? "", body: Buffer.concat(chunks).toString("utf8") };
  }
  throw new Error("Too many redirects");
}

export async function fetchJson<T>(url: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "user-agent": USER_AGENT, accept: "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

// ---- robots.txt (simple, conservative parser) ----
const robotsCache = new Map<string, { rules: string[]; at: number }>();

export function parseRobots(text: string): string[] {
  // Returns Disallow prefixes that apply to user-agent "*" or our bot.
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim());
  const disallow: string[] = [];
  let applies = false;
  let inAgentBlock = false;
  for (const line of lines) {
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, key, value] = m;
    const k = key.toLowerCase();
    if (k === "user-agent") {
      if (!inAgentBlock) applies = false;
      inAgentBlock = true;
      if (value === "*" || /nexus/i.test(value)) applies = true;
    } else {
      inAgentBlock = false;
      if (applies && k === "disallow" && value) disallow.push(value);
    }
  }
  return disallow;
}

export async function robotsAllows(rawUrl: string): Promise<boolean> {
  const url = new URL(rawUrl);
  const origin = url.origin;
  let entry = robotsCache.get(origin);
  if (!entry || Date.now() - entry.at > 6 * 3600_000) {
    try {
      const page = await fetchPublic(`${origin}/robots.txt`, { maxBytes: 200_000, timeoutMs: 8000, accept: "text/plain" });
      entry = { rules: page.status === 200 ? parseRobots(page.body) : [], at: Date.now() };
    } catch {
      entry = { rules: [], at: Date.now() };
    }
    robotsCache.set(origin, entry);
  }
  const path = url.pathname + url.search;
  return !entry.rules.some((rule) => path.startsWith(rule.replace(/\*.*$/, "")));
}
