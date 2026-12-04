export function domainOf(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, "").toLowerCase();
  } catch { return null; }
}

export function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Projects are de-duplicated by website domain when known, otherwise by name. */
export function dedupeKey(name: string, website?: string | null): string {
  const d = domainOf(website);
  const generic = ["twitter.com", "x.com", "t.me", "linktr.ee", "medium.com", "github.com", "discord.gg", "notion.site", "gitbook.io"];
  if (d && !generic.some((g) => d === g || d.endsWith(`.${g}`))) return `d:${d}`;
  return `n:${slugify(name)}`;
}

export function cleanXHandle(v?: string | null): string | null {
  if (!v) return null;
  const m = v.trim().match(/(?:twitter\.com|x\.com)\/(#!\/)?@?([A-Za-z0-9_]{1,15})/i);
  const h = m ? m[2] : v.trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(h)) return null;
  if (["intent", "share", "home", "i", "search", "hashtag"].includes(h.toLowerCase())) return null;
  return h;
}

export function normalizeEmail(v: string): string {
  return v.trim().toLowerCase();
}
