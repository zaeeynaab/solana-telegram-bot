import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { WalletIntelPanel } from "../components/WalletIntelPanel";
import { Address, Card, Empty, ErrorBox, Loading, Notice } from "../components/ui";
import { dt, num, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { TrackedWallet } from "../types";

export default function WalletDetail() {
  const { address = "" } = useParams();
  const nav = useNavigate();
  const { data, error, loading, reload } = useApi<TrackedWallet>(`/wallets/${address}`);
  const [note, setNote] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [labels, setLabels] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const run = async (fn: () => Promise<unknown>) => { setErr(await attempt(fn)); reload(); };
  return (
    <>
      <div className="page-h">
        <div><h1>{data.name ?? "Tracked wallet"}</h1><Address value={address} n={8} /></div>
        <div className="row">
          <button onClick={() => run(() => api.patch(`/wallets/${address}`, { following: !data.following }))}>{data.following ? "Unfollow" : "Follow"}</button>
          <button className="danger" onClick={async () => { if (confirm("Stop tracking this wallet?")) { const m = await attempt(() => api.del(`/wallets/${address}`)); if (m) setErr(m); else nav("/smart-money"); } }}>Remove</button>
        </div>
      </div>
      <ErrorBox error={err} />
      <Notice kind={data.activity_available ? "info" : "warn"}>{data.activity_notice}</Notice>
      {data.trades && (
        <WalletIntelPanel intel={{ profile: data.profile ?? null, profile_history: data.profile_history ?? [], token_entries: data.token_entries ?? [],
          trades: data.trades, clusters: data.clusters ?? [], narratives: data.narratives ?? [] }} />
      )}
      <div style={{ height: 16 }} />
      <div className="grid g2">
        <Card title="Profile">
          <div className="form">
            <input value={name ?? data.name ?? ""} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Wallet name" />
            <button onClick={() => run(() => api.patch(`/wallets/${address}`, { name: name ?? data.name }))}>Save name</button>
          </div>
          <div className="form">
            <input value={labels ?? data.labels.join(", ")} onChange={(e) => setLabels(e.target.value)} placeholder="Labels, comma-separated" aria-label="Labels" />
            <button onClick={() => run(() => api.patch(`/wallets/${address}`, { labels: (labels ?? "").split(",").map((l) => l.trim()).filter(Boolean) }))}>Save labels</button>
          </div>
          <dl className="kv">
            <dt>Tracking since</dt><dd>{dt(data.created_at)}</dd>
            <dt>Following</dt><dd>{data.following ? "yes" : "no"}</dd>
            <dt>CORESIGHT smart wallet</dt>
            <dd>{data.smart_wallet ? <Link to={`/smart-money/${address}`}>{data.smart_wallet.label ?? "yes"}: {usd(data.smart_wallet.total_profit_usd)} over {num(data.smart_wallet.calls_traded, 0)} calls</Link> : "not listed by CORESIGHT"}</dd>
          </dl>
        </Card>
        <Card title="Notes">
          <form className="form" onSubmit={async (e) => { e.preventDefault(); if (note.trim()) { await run(() => api.post(`/wallets/${address}/notes`, { body: note })); setNote(""); } }}>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (never paste seed phrases or keys)" aria-label="Note" />
            <button className="primary" type="submit">Add note</button>
          </form>
          {data.notes.length ? (
            <ul className="events">{data.notes.map((n) => (
              <li key={n.id} className="event"><div className="event-top"><span className="muted">{dt(n.created_at)}</span><button className="icon-btn" style={{ marginLeft: "auto" }} onClick={() => run(() => api.del(`/wallets/${address}/notes/${n.id}`))}>delete</button></div><div className="event-reason">{n.body}</div></li>
            ))}</ul>
          ) : <Empty>No notes.</Empty>}
        </Card>
      </div>
    </>
  );
}
