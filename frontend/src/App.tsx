import { useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { DataModeBanner } from "./components/DataModeBanner";
import Overview from "./pages/Overview";
import Narratives from "./pages/Narratives";
import NarrativeDetail from "./pages/NarrativeDetail";
import SmartMoney from "./pages/SmartMoney";
import SmartWalletDetail from "./pages/SmartWalletDetail";
import WalletDetail from "./pages/WalletDetail";
import Clusters from "./pages/Clusters";
import Tokens from "./pages/Tokens";
import TokenDetail from "./pages/TokenDetail";
import Feed from "./pages/Feed";
import Alerts from "./pages/Alerts";
import Watchlists from "./pages/Watchlists";
import Settings from "./pages/Settings";

export const NAV: [string, string][] = [
  ["/", "Overview"],
  ["/narratives", "Narratives"],
  ["/smart-money", "Smart Money"],
  ["/clusters", "Wallet Clusters"],
  ["/tokens", "Token Intelligence"],
  ["/feed", "Activity Feed"],
  ["/alerts", "Alerts"],
  ["/watchlists", "Watchlists"],
  ["/settings", "Settings"],
];

export default function App() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  return (
    <div className="shell">
      <aside className={`side ${open ? "open" : ""}`}>
        <div className="brand">
          <span className="logo" aria-hidden>◎</span> Narrative Radar
        </div>
        <nav onClick={() => setOpen(false)}>
          {NAV.map(([to, label]) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "active" : "")}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot muted">Solana · data from CORESIGHT API</div>
      </aside>
      <main className="main">
        <header className="top">
          <button className="menu-btn" onClick={() => setOpen(!open)} aria-label="Toggle navigation">☰</button>
          <DataModeBanner key={loc.pathname} />
        </header>
        <div className="content">
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/narratives" element={<Narratives />} />
            <Route path="/narratives/:id" element={<NarrativeDetail />} />
            <Route path="/smart-money" element={<SmartMoney />} />
            <Route path="/smart-money/:address" element={<SmartWalletDetail />} />
            <Route path="/wallets/:address" element={<WalletDetail />} />
            <Route path="/clusters" element={<Clusters />} />
            <Route path="/tokens" element={<Tokens />} />
            <Route path="/tokens/:mint" element={<TokenDetail />} />
            <Route path="/feed" element={<Feed />} />
            <Route path="/alerts" element={<Alerts />} />
            <Route path="/watchlists" element={<Watchlists />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<p>Page not found.</p>} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
