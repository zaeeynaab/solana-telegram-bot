import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, ExternalLink, Field, Notice, PageHeader } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { addPortfolioItem, portfolioAction, saveProfile } from "@/app/actions/profile";
import type { Profile } from "@/lib/data";
import type { SP } from "@/lib/page";

export const metadata = { title: "My Profile" };

export default async function ProfilePage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const { p, items } = await withUser(user.id, async (tx) => ({
    p: (await tx<Profile[]>`select * from profiles`)[0],
    items: await tx<{ id: string; title: string; description: string; url: string; kind: string; file_name: string | null; file_size: number | null; approved_for_sharing: boolean }[]>`select id, title, description, url, kind, file_name, file_size, approved_for_sharing from portfolio_items order by created_at desc`,
  }));
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="My Profile" description="NEXUS writes every pitch from this profile. It will never invent experience, clients, results or prices, so anything you want it to mention must be written here." />
      <div className="grid gap-6 lg:grid-cols-3">
        <form action={saveProfile} className="space-y-6 lg:col-span-2">
          <Card title="About you">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><input name="display_name" defaultValue={p.display_name} className="input" required /></Field>
              <Field label="Headline"><input name="headline" defaultValue={p.headline} className="input" /></Field>
              <div className="sm:col-span-2"><Field label="Short bio"><textarea name="bio" defaultValue={p.bio} rows={3} className="input" /></Field></div>
              <Field label="Website"><input name="website" defaultValue={p.website} className="input" placeholder="https://" /></Field>
              <Field label="Booking link (Calendly etc.)"><input name="booking_url" defaultValue={p.booking_url} className="input" placeholder="https://" /></Field>
              <Field label="X handle"><input name="x_handle" defaultValue={p.x_handle} className="input" /></Field>
              <Field label="Telegram handle"><input name="telegram_handle" defaultValue={p.telegram_handle} className="input" /></Field>
            </div>
          </Card>
          <Card title="Services and interests">
            <div className="space-y-3">
              <Field label="Services (one per line, optionally “Service - short description”)"><textarea name="services" rows={8} className="input font-mono text-xs" defaultValue={p.services.map((s) => (s.description ? `${s.name} - ${s.description}` : s.name)).join("\n")} /></Field>
              <Field label="Areas of interest (comma or one per line)" hint="Used to target discovery and scoring."><textarea name="interests" rows={3} className="input" defaultValue={p.interests.join(", ")} /></Field>
            </div>
          </Card>
          <Card title="Proof (only what is true)">
            <div className="space-y-3">
              <Field label="Achievements: one per line, “Title | detail | link”" hint="Leave empty if you prefer pitches not to mention achievements."><textarea name="achievements" rows={4} className="input font-mono text-xs" defaultValue={p.achievements.map((a) => [a.title, a.detail, a.url].filter(Boolean).join(" | ")).join("\n")} /></Field>
              <Field label="Previous work and clients: one per line, “Client | project | description | link”" hint="Pitches may only name clients listed here."><textarea name="past_work" rows={4} className="input font-mono text-xs" defaultValue={p.past_work.map((w) => [w.client, w.project, w.description, w.url].filter(Boolean).join(" | ")).join("\n")} /></Field>
            </div>
          </Card>
          <Card title="How you communicate">
            <div className="space-y-3">
              <Field label="Tone and style"><textarea name="tone_notes" rows={3} className="input" defaultValue={p.tone_notes} /></Field>
              <Field label="What NEXUS may say about pricing" hint="Used when someone asks for your rates. NEXUS never makes up prices."><textarea name="rates_policy" rows={2} className="input" defaultValue={p.rates_policy} /></Field>
              <Field label="Email signature"><textarea name="signature" rows={3} className="input" defaultValue={p.signature} placeholder={"Lamza\nWeb3 content strategist & video creator\nx.com/yourhandle"} /></Field>
            </div>
          </Card>
          <SubmitButton>Save profile</SubmitButton>
        </form>
        <div id="portfolio" className="space-y-6">
          <Card title="Portfolio">
            <ul className="mb-4 space-y-3 text-sm">
              {items.map((i) => (
                <li key={i.id} className="rounded-lg border border-slate-100 p-2.5">
                  <div className="flex items-center gap-2"><span className="font-medium">{i.title}</span><Badge>{i.kind}</Badge>{!i.approved_for_sharing && <Badge tone="amber">private</Badge>}</div>
                  {i.description && <p className="text-xs text-slate-600">{i.description}</p>}
                  {i.url && <ExternalLink href={i.url} />}
                  {i.file_name && <a href={`/api/portfolio/${i.id}`} target="_blank" className="block text-xs text-brand-700 underline">{i.file_name} ({Math.round((i.file_size ?? 0) / 1024)} KB)</a>}
                  <div className="mt-1 flex gap-1">
                    <form action={portfolioAction}><input type="hidden" name="id" value={i.id} /><input type="hidden" name="op" value="toggle" /><SubmitButton className="btn-ghost btn-sm">{i.approved_for_sharing ? "Stop sharing in pitches" : "Allow in pitches"}</SubmitButton></form>
                    <form action={portfolioAction}><input type="hidden" name="id" value={i.id} /><input type="hidden" name="op" value="delete" /><SubmitButton className="btn-ghost btn-sm text-rose-600" confirm="Delete this item?">Delete</SubmitButton></form>
                  </div>
                </li>
              ))}
              {!items.length && <li className="text-slate-500">No portfolio items yet. Pitches and portfolio replies can only share what you add here.</li>}
            </ul>
            <form action={addPortfolioItem} className="space-y-2 border-t border-slate-100 pt-3">
              <input name="title" required className="input" placeholder="Title (e.g. Explainer video for a DeFi launch)" />
              <textarea name="description" rows={2} className="input" placeholder="What it is and your role" />
              <select name="kind" className="input"><option value="video">Video</option><option value="article">Article / thread</option><option value="link">Other link</option></select>
              <input name="url" className="input" placeholder="https:// link (YouTube, X, Drive…)" />
              <label className="block text-xs text-slate-600">…or upload a file (max 10 MB)<input type="file" name="file" className="mt-1 block w-full text-xs" accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.webm,.txt,.docx,.pptx" /></label>
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="approved_for_sharing" defaultChecked /> NEXUS may share this in pitches and replies</label>
              <SubmitButton className="btn-secondary">Add to portfolio</SubmitButton>
            </form>
          </Card>
        </div>
      </div>
    </>
  );
}
