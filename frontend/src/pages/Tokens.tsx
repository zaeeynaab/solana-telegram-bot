import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { TokenTable } from "../components/TokenTable";
import { Card, ErrorBox, Loading, Select } from "../components/ui";
import { useApi } from "../hooks";
import { NarrativeStats, TokenRow } from "../types";

const SORTS: [string, string][] = [
  ["called_at", "Most recent call"],
  ["smart_money", "Most smart money at call"],
  ["peak_multiple", "Highest peak multiple"],
  ["alpha_score", "Highest alpha score"],
  ["market_cap", "Largest market cap at call"],
];

export default function Tokens() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const sort = params.get("sort") ?? "called_at";
  const narrative = params.get("narrative_id") ?? "";
  const status = params.get("status") ?? "";
  const page = Number(params.get("page") ?? "0");
  const qs = new URLSearchParams({ sort, limit: "50", offset: String(page * 50) });
  if (params.get("q")) qs.set("q", params.get("q")!);
  if (narrative) qs.set("narrative_id", narrative);
  if (status) qs.set("status", status);
  const { data, error, loading } = useApi<{ total: number; items: TokenRow[] }>(`/tokens?${qs}`);
  const nars = useApi<NarrativeStats[]>("/narratives");
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== "page") p.delete("page");
    setParams(p);
  };
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Token Intelligence</h1>
          <p className="muted">Every token CORESIGHT has called, with readings captured at the call and outcomes since.</p>
        </div>
      </div>
      <Card>
        <form className="form" onSubmit={(e) => { e.preventDefault(); set("q", q.trim()); }}>
          <input placeholder="Search symbol, name or mint address" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tokens" />
          <button className="primary" type="submit">Search</button>
          <Select label="Sort" value={sort} onChange={(v) => set("sort", v)} options={SORTS} />
          <Select label="Narrative" value={narrative} onChange={(v) => set("narrative_id", v)} options={[["", "All narratives"], ...(nars.data ?? []).map((n): [string, string] => [String(n.id), n.name])]} />
          <Select label="Outcome" value={status} onChange={(v) => set("status", v)} options={[["", "Any outcome"], ["measuring", "Measuring"], ["measured", "Measured"], ["null_measurement", "Dead (no move)"]]} />
        </form>
        <ErrorBox error={error} />
        {loading && !data ? <Loading /> : data && (
          <>
            <p className="muted">{data.total} tokens</p>
            <TokenTable rows={data.items} empty="No tokens match. CORESIGHT data exists only for tokens it has called." />
            <div className="row" style={{ marginTop: 12 }}>
              <button disabled={page === 0} onClick={() => set("page", String(page - 1))}>← Prev</button>
              <span className="muted">Page {page + 1} of {Math.max(1, Math.ceil(data.total / 50))}</span>
              <button disabled={(page + 1) * 50 >= data.total} onClick={() => set("page", String(page + 1))}>Next →</button>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
