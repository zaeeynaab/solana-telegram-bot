import * as cheerio from "cheerio";
import { fetchPublic } from "./http";

export type JobPost = { title: string; company: string | null; url: string; published: Date | null; summary: string };

// Public RSS feeds of Web3 job boards. Editable in Settings; verify each feed works with the "Test feeds" button.
export const DEFAULT_JOB_FEEDS = [
  "https://cryptocurrencyjobs.co/index.xml",
  "https://web3.career/rss",
];

const ROLE_WORDS = /(content|video|marketing|community|social|creator|writer|copywrit|growth|brand|storytell|ambassador|kol|editor|comms|communications)/i;

export function parseJobFeed(xml: string): JobPost[] {
  const $ = cheerio.load(xml, { xml: true });
  const items: JobPost[] = [];
  $("item, entry").each((_, el) => {
    const node = $(el);
    const title = node.find("title").first().text().trim();
    const link = node.find("link").first().attr("href") || node.find("link").first().text().trim();
    const date = node.find("pubDate, published, updated").first().text().trim();
    const desc = cheerio.load(node.find("description, summary, content").first().text() || "").text().replace(/\s+/g, " ").trim();
    if (!title || !link) return;
    const m = title.match(/\s(?:at|@|-|–|\|)\s+([^|–-]+?)\s*$/i);
    items.push({ title, company: m ? m[1].trim() : null, url: link, published: date ? new Date(date) : null, summary: desc.slice(0, 400) });
  });
  return items;
}

export function relevantJobs(posts: JobPost[], maxAgeDays = 45, now = Date.now()): JobPost[] {
  return posts.filter((p) => ROLE_WORDS.test(p.title) && (!p.published || isNaN(p.published.getTime()) || now - p.published.getTime() < maxAgeDays * 86400_000));
}

export async function fetchJobFeed(url: string): Promise<JobPost[]> {
  const page = await fetchPublic(url, { accept: "application/rss+xml,application/atom+xml,application/xml,text/xml" });
  if (page.status !== 200) throw new Error(`Feed responded ${page.status}`);
  return parseJobFeed(page.body);
}
