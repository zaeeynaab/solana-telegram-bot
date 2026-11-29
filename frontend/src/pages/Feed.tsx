import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { Card, ErrorBox, EventList, FeedEvent, Loading, Select } from "../components/ui";
import { EVENT_LABELS } from "../format";
import { useApi } from "../hooks";
import { NarrativeStats } from "../types";

type FeedData = { event_types: Record<string, string>; items: FeedEvent[] };

export default function Feed() {
  const [params, setParams] = useSearchParams();
  const type = params.get("event_type") ?? "";
  const narrative = params.get("narrative_id") ?? "";
  const mint = params.get("mint") ?? "";
  const wallet = params.get("wallet") ?? "";
  const hist = params.get("include_historical") ?? "true";
  const qs = new URLSearchParams({ limit: "50", include_historical: hist });
  if (type) qs.set("event_type", type);
  if (narrative) qs.set("narrative_id", narrative);
  if (mint) qs.set("mint", mint);
  if (wallet) qs.set("wallet", wallet);
  const { data, error, loading } = useApi<FeedData>(`/feed?${qs}`);
  const nars = useApi<NarrativeStats[]>("/narratives");
  const [more, setMore] = useState<FeedEvent[]>([]);
  const [mintIn, setMintIn] = useState(mint);
  const [walletIn, setWalletIn] = useState(wallet);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p); setMore([]); };
  const items = [...(data?.items ?? []), ...more];
  const loadMore = async () => {
    const last = items[items.length - 1];
    if (!last) return;
    const q = new URLSearchParams(qs);
    q.set("before_id", String(last.id));
    const r = await api.get<FeedData>(`/feed?${q}`);
    setMore((m) => [...m, ...r.items]);
  };
  return (
    <>
      <div className="page-h">
        <div><h1>Activity Feed</h1><p className="muted">Every detected event, with the reason it was generated.</p></div>
      </div>
      <Card>
        <div className="form">
          <Select label="Event type" value={type} onChange={(v) => set("event_type", v)} options={[["", "All event types"], ...Object.entries(EVENT_LABELS)]} />
          <Select label="Narrative" value={narrative} onChange={(v) => set("narrative_id", v)} options={[["", "All narratives"], ...(nars.data ?? []).map((n): [string, string] => [String(n.id), n.name])]} />
          <Select label="Historical events" value={hist} onChange={(v) => set("include_historical", v)} options={[["true", "Include historical backfill"], ["false", "New events only"]]} />
        </div>
        <form className="form" onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(params); mintIn ? p.set("mint", mintIn.trim()) : p.delete("mint"); walletIn ? p.set("wallet", walletIn.trim()) : p.delete("wallet"); setParams(p); setMore([]); }}>
          <input placeholder="Filter by token mint" value={mintIn} onChange={(e) => setMintIn(e.target.value)} aria-label="Token mint filter" />
          <input placeholder="Filter by wallet address" value={walletIn} onChange={(e) => setWalletIn(e.target.value)} aria-label="Wallet filter" />
          <button type="submit">Apply</button>
        </form>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : (
          <>
            <EventList events={items} />
            {items.length >= 50 && <button style={{ marginTop: 12 }} onClick={loadMore}>Load older events</button>}
          </>
        )}
        <p className="muted">Tracked-wallet buys and sells are not shown: the CORESIGHT API has no wallet transaction data.</p>
      </Card>
    </>
  );
}
