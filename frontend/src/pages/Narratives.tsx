import { useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { Card, ErrorBox, Loading, Select } from "../components/ui";
import { ago, mult, num, pct } from "../format";
import { attempt, useApi } from "../hooks";
import { NarrativeStats } from "../types";

const SORTS: [string, string][] = [["calls_7d", "Calls (7d)"], ["calls_24h", "Calls (24h)"], ["smart_money_total", "Smart money"], ["hit_rate", "Hit rate"], ["token_count", "Tokens"], ["name", "Name"]];

export default function Narratives() {
  const { data, error, loading, reload } = useApi<NarrativeStats[]>("/narratives");
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [sort, setSort] = useState("calls_7d");
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const msg = await attempt(() => api.post("/narratives", { name, keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean) }));
    setErr(msg);
    if (!msg) { setName(""); setKeywords(""); reload(); }
  };
  if (loading && !data) return <Loading />;
  const rows = [...(data ?? [])].sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : ((b as any)[sort] ?? -1) - ((a as any)[sort] ?? -1));
  const chart = rows.filter((r) => r.token_count > 0).slice(0, 12).map((r) => ({ name: r.name, calls_7d: r.calls_7d, smart_money: r.smart_money_total ?? 0 }));
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Narratives</h1>
          <p className="muted">Group called tokens into market narratives. Tokens join a narrative only when you add or confirm them. Keyword matches are suggestions, never automatic classification.</p>
        </div>
      </div>
      <ErrorBox error={error} />
      <Card title="Compare narratives (tokens with data)">
        {chart.length ? (
          <div style={{ width: "100%", height: 240 }}>
            <ResponsiveContainer>
              <BarChart data={chart} margin={{ top: 8, right: 8, left: -16, bottom: 40 }}>
                <CartesianGrid stroke="#1b2638" vertical={false} />
                <XAxis dataKey="name" tick={{ fill: "#7d8ca3", fontSize: 11 }} angle={-25} textAnchor="end" interval={0} />
                <YAxis tick={{ fill: "#7d8ca3", fontSize: 11 }} allowDecimals={false} />
                <Tooltip contentStyle={{ background: "#121a27", border: "1px solid #24324a" }} />
                <Legend wrapperStyle={{ fontSize: 12 }} verticalAlign="top" />
                <Bar dataKey="calls_7d" name="Calls (7d)" fill="#4f8cff" />
                <Bar dataKey="smart_money" name="Smart-money wallets at call" fill="#22c58b" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : <p className="muted">Add tokens to narratives to compare them.</p>}
      </Card>
      <div style={{ height: 16 }} />
      <Card title="All narratives" actions={<Select label="Sort narratives" value={sort} onChange={setSort} options={SORTS} />}>
        <form className="form" onSubmit={create}>
          <input placeholder="New narrative name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Narrative name" />
          <input placeholder="Suggestion keywords, comma-separated (optional)" value={keywords} onChange={(e) => setKeywords(e.target.value)} aria-label="Keywords" />
          <button className="primary" type="submit">Create narrative</button>
        </form>
        <ErrorBox error={err} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Narrative</th><th className="num">Tokens</th><th className="num">Calls 24h</th><th className="num">Calls 7d</th><th className="num">Smart $ total</th><th className="num">Tokens w/ smart $</th><th className="num">Measured</th><th className="num">Hit rate (≥2x)</th><th className="num">Avg peak</th><th>Last call</th></tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr key={n.id}>
                  <td><Link to={`/narratives/${n.id}`}>{n.name}</Link>{n.is_custom && <span className="chip chip-muted" style={{ marginLeft: 6 }}>custom</span>}</td>
                  <td className="num">{n.token_count}</td>
                  <td className="num">{n.calls_24h}</td>
                  <td className="num">{n.calls_7d}</td>
                  <td className="num">{num(n.smart_money_total, 0)}</td>
                  <td className="num">{n.tokens_with_smart_money}</td>
                  <td className="num">{n.measured_calls}</td>
                  <td className="num">{pct(n.hit_rate)}</td>
                  <td className="num">{mult(n.avg_peak_multiple)}</td>
                  <td>{ago(n.last_call_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
