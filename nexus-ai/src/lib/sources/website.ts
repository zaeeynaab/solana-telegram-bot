import * as cheerio from "cheerio";
import { fetchPublic, robotsAllows } from "./http";
import { cleanXHandle, domainOf } from "./normalize";

export type PageExtract = {
  url: string; title: string; description: string; text: string;
  links: { href: string; text: string }[];
  emails: string[];
};

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IGNORE_EMAIL = /(example\.com|sentry|wixpress|\.png|\.jpg|\.svg|\.webp|noreply|no-reply|domain\.com|email\.com)/i;

export function extractPage(url: string, html: string): PageExtract {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim() || $('meta[property="og:title"]').attr("content") || "";
  const description = $('meta[name="description"]').attr("content") || $('meta[property="og:description"]').attr("content") || "";
  const links: { href: string; text: string }[] = [];
  $("a[href]").each((_, a) => {
    const raw = $(a).attr("href") ?? "";
    try {
      const href = raw.startsWith("mailto:") ? raw : new URL(raw, url).toString();
      links.push({ href, text: $(a).text().replace(/\s+/g, " ").trim().slice(0, 80) });
    } catch { /* ignore bad links */ }
  });
  $("script, style, noscript, svg, iframe").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const emails = new Set<string>();
  for (const l of links) if (l.href.startsWith("mailto:")) emails.add(l.href.slice(7).split("?")[0].toLowerCase());
  for (const m of text.match(EMAIL_RE) ?? []) emails.add(m.toLowerCase());
  return { url, title, description, text, links, emails: [...emails].filter((e) => !IGNORE_EMAIL.test(e)) };
}

export type SiteSignals = {
  website: string; reachable: boolean; title: string; description: string;
  socials: { x?: string; telegram?: string; discord?: string; youtube?: string; medium?: string; mirror?: string; github?: string; linkedin?: string };
  x_handle: string | null;
  emails: string[];
  contact_page: string | null; careers_page: string | null; blog_page: string | null; docs_page: string | null; media_kit: string | null;
  has_youtube: boolean; embedded_videos: number;
  launch_keywords: string[];
  hiring_keywords: string[];
  pages: { url: string; title: string; ok: boolean; skipped_reason?: string }[];
};

const LAUNCH_WORDS = ["tge", "token generation", "airdrop", "testnet", "mainnet", "launch", "points program", "public sale", "presale", "beta", "waitlist", "coming soon", "season 1"];
const HIRING_WORDS = ["we're hiring", "we are hiring", "join our team", "open positions", "careers", "content creator", "community manager", "marketing manager", "video editor"];

function firstLink(links: { href: string; text: string }[], re: RegExp, sameDomain?: string) {
  return links.find((l) => re.test(l.href) && (!sameDomain || domainOf(l.href)?.endsWith(sameDomain)))?.href ?? null;
}

/** Visits the homepage plus a few useful internal pages and returns factual signals. */
export async function analyzeWebsite(website: string, maxPages = 4): Promise<{ signals: SiteSignals; pages: PageExtract[] }> {
  const base = website.startsWith("http") ? website : `https://${website}`;
  const domain = domainOf(base) ?? "";
  const pages: PageExtract[] = [];
  const pageLog: SiteSignals["pages"] = [];

  const visit = async (url: string) => {
    if (pageLog.some((p) => p.url === url)) return null;
    try {
      if (!(await robotsAllows(url))) { pageLog.push({ url, title: "", ok: false, skipped_reason: "robots.txt disallows" }); return null; }
      const res = await fetchPublic(url);
      if (res.status >= 400 || !res.contentType.includes("html")) { pageLog.push({ url, title: "", ok: false, skipped_reason: `HTTP ${res.status}` }); return null; }
      const page = extractPage(res.url, res.body);
      pages.push(page);
      pageLog.push({ url: res.url, title: page.title, ok: true });
      return page;
    } catch (e) {
      pageLog.push({ url, title: "", ok: false, skipped_reason: (e as Error).message.slice(0, 120) });
      return null;
    }
  };

  const home = await visit(base);
  const links = home?.links ?? [];
  const contact = firstLink(links, /\/(contact|partner|business|press|media)/i, domain);
  const careers = firstLink(links, /\/(careers|jobs|join|hiring)|jobs\.|ashbyhq|lever\.co|greenhouse\.io|notion\.site.*(career|job)/i);
  const blog = firstLink(links, /\/(blog|news|updates|insights)|medium\.com|mirror\.xyz|substack\.com|paragraph\.xyz/i);
  const docs = firstLink(links, /\/(docs|whitepaper|litepaper)|gitbook\.io|docs\./i);
  const mediaKit = firstLink(links, /(media-?kit|brand-?kit|brand-assets|press-kit)/i);
  for (const u of [contact, careers, blog].filter(Boolean).slice(0, Math.max(0, maxPages - 1)) as string[]) {
    if (domainOf(u)?.endsWith(domain)) await visit(u);
  }

  const all = pages.flatMap((p) => p.links);
  const text = pages.map((p) => p.text.toLowerCase()).join(" ");
  const x = firstLink(all, /(twitter\.com|x\.com)\/[A-Za-z0-9_]+/i);
  const youtube = firstLink(all, /youtube\.com\/(@|c\/|channel\/|user\/)|youtu\.be/i);
  const embedded = pages.reduce((n, p) => n + (p.links.filter((l) => /youtube\.com\/watch|youtu\.be\/|vimeo\.com\/\d/.test(l.href)).length), 0);

  return {
    pages,
    signals: {
      website: base, reachable: !!home, title: home?.title ?? "", description: home?.description ?? "",
      socials: {
        x: x ?? undefined, youtube: youtube ?? undefined,
        telegram: firstLink(all, /t\.me\//i) ?? undefined, discord: firstLink(all, /discord\.(gg|com\/invite)/i) ?? undefined,
        medium: firstLink(all, /medium\.com/i) ?? undefined, mirror: firstLink(all, /mirror\.xyz/i) ?? undefined,
        github: firstLink(all, /github\.com\//i) ?? undefined, linkedin: firstLink(all, /linkedin\.com\/company/i) ?? undefined,
      },
      x_handle: cleanXHandle(x),
      emails: [...new Set(pages.flatMap((p) => p.emails))].slice(0, 10),
      contact_page: contact, careers_page: careers, blog_page: blog, docs_page: docs, media_kit: mediaKit,
      has_youtube: !!youtube, embedded_videos: embedded,
      launch_keywords: LAUNCH_WORDS.filter((w) => text.includes(w)),
      hiring_keywords: HIRING_WORDS.filter((w) => text.includes(w)),
      pages: pageLog,
    },
  };
}
