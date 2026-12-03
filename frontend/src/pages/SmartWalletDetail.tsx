import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { WalletIntelPanel } from "../components/WalletIntelPanel";
import { Address, ErrorBox, Loading, Notice } from "../components/ui";
import { attempt, useApi } from "../hooks";
import { WalletIntel } from "../types";

type Detail = WalletIntel & { wallet: string; label: string | null; tracked?: boolean; tags?: string[] };

export default function SmartWalletDetail() {
  const { address = "" } = useParams();
  const { data, error, loading } = useApi<Detail>(`/smart-wallets/${address}`);
  const [msg, setMsg] = useState<string | null>(null);
  if (loading && !data) return <Loading />;
  if (!data) {
    return (
      <>
        <ErrorBox error={error} />
        {SOLANA_ADDRESS.test(address) && <p>This wallet hasn't been discovered yet. <Link to={`/wallets/${address}`}>Open it as a followed wallet</Link>.</p>}
      </>
    );
  }
  const follow = async () => setMsg((await attempt(() => api.post("/wallets", { address, name: data.label }))) ?? "Now following: its buys and sells will be tracked.");
  return (
    <>
      <div className="page-h">
        <div>
          <h1>{data.label ?? "Profitable wallet"}</h1>
          <Address value={address} n={8} /> {(data.profile?.tags ?? []).map((t) => <span key={t} className="chip" style={{ marginLeft: 4 }}>{t}</span>)}
        </div>
        <div className="row">
          {data.tracked ? <Link to={`/wallets/${address}`}>Following → profile</Link> : <button className="primary" onClick={follow}>Follow wallet</button>}
          <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">Solscan ↗</a>
        </div>
      </div>
      {msg && <Notice>{msg}</Notice>}
      {data.profile ? <WalletIntelPanel intel={data} /> : <Notice>This wallet comes from CORESIGHT's smart-wallet list; detailed PnL isn't available yet.</Notice>}
    </>
  );
}
