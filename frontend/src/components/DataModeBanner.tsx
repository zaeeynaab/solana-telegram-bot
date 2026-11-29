import { useApi } from "../hooks";
import { ago } from "../format";

type Status = {
  data: { mode: string; last_successful_sync_at: string | null; auth_ok: boolean | null; auth_error: string | null };
  coresight: { plan: string | null };
};

export function DataModeBanner() {
  const { data, error } = useApi<Status>("/status");
  if (error) return <div className="mode mode-err"><span className="dot" /> Backend unreachable: {error}</div>;
  if (!data) return null;
  const d = data.data;
  if (d.mode === "live") {
    return (
      <div className="mode mode-live">
        <span className="dot" /> Live · CORESIGHT {data.coresight.plan ?? ""} plan · synced {ago(d.last_successful_sync_at)}
      </div>
    );
  }
  let why = "No successful CORESIGHT sync yet.";
  if (d.auth_ok === false) why = `CORESIGHT rejected the API key (${d.auth_error ?? "invalid_key"}). Showing stored data only.`;
  else if (d.last_successful_sync_at) why = `Last successful sync ${ago(d.last_successful_sync_at)}. Showing stored historical data.`;
  return <div className="mode mode-hist"><span className="dot" /> Historical · {why}</div>;
}
