import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import App from "./App";
import { mult, short, usd } from "./format";

type Handler = (url: string, init?: RequestInit) => unknown;

function mockFetch(routes: Record<string, Handler>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    const body = key ? routes[key](url, init) : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  return calls;
}

const STATUS = {
  data: { mode: "historical", last_successful_sync_at: null, auth_ok: false, auth_checked_at: null, auth_error: "invalid_key" },
  coresight: { plan: null, delay_minutes: null, api_version: null, rate_limit: null, rate_remaining: null, requests_this_month: 0, smart_wallets: null, backfill_completed_at: null },
  telegram_configured: false, jobs: {}, intervals_minutes: {}, scheduler_running: false,
};
const EMPTY_OVERVIEW = {
  counts: { tracked_wallets: 0, smart_wallets: 0, tokens: 0, calls: 0, calls_24h: 0, calls_with_smart_money: 0, narratives: 11, active_narratives: 0, alerts_sent: 0 },
  latest_stats: null, narratives: [], smart_money_tokens: [], recent_events: [], latest_alerts: [], calls_timeline: [],
};

function renderAt(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

test("formatters never invent values", () => {
  expect(usd(null)).toBe("—");
  expect(mult(undefined)).toBe("—");
  expect(usd(1840000)).toBe("$1.84M");
  expect(short("So11111111111111111111111111111111111111112")).toBe("So11…1112");
});

test("overview shows empty-state notice and historical banner, not fake numbers", async () => {
  mockFetch({ "/api/status": () => STATUS, "/api/overview": () => EMPTY_OVERVIEW });
  renderAt("/");
  expect(await screen.findByText(/No CORESIGHT data has been collected yet/)).toBeInTheDocument();
  expect(await screen.findByText(/CORESIGHT rejected the API key/)).toBeInTheDocument();
  expect(screen.getByText("Tokens called").previousSibling).toHaveTextContent("0");
  for (const label of ["Overview", "Narratives", "Smart Money", "Wallet Clusters", "Token Intelligence", "Activity Feed", "Alerts", "Watchlists", "Settings"]) {
    expect(screen.getAllByRole("link", { name: label }).length).toBeGreaterThan(0);
  }
});

test("creating a narrative posts to the backend", async () => {
  const calls = mockFetch({ "/api/status": () => STATUS, "/api/narratives": () => [] });
  renderAt("/narratives");
  fireEvent.change(await screen.findByLabelText("Narrative name"), { target: { value: "Solana AI" } });
  fireEvent.change(screen.getByLabelText("Keywords"), { target: { value: "ai, agent" } });
  fireEvent.click(screen.getByRole("button", { name: "Create narrative" }));
  await waitFor(() => expect(calls.some((c) => c.init?.method === "POST")).toBe(true));
  const post = calls.find((c) => c.init?.method === "POST")!;
  expect(post.url).toBe("/api/narratives");
  expect(JSON.parse(String(post.init!.body))).toEqual({ name: "Solana AI", keywords: ["ai", "agent"] });
});

test("tracked wallet form rejects non-Solana addresses client-side", async () => {
  const calls = mockFetch({ "/api/status": () => STATUS, "/api/smart-wallets": () => ({ status: null, items: [], total: 0, formula: "", providers: {}, unavailable: [] }), "/api/wallets": () => [] });
  renderAt("/smart-money");
  fireEvent.click(await screen.findByRole("button", { name: "Wallets I follow" }));
  fireEvent.change(await screen.findByLabelText("Wallet address"), { target: { value: "0x1234" } });
  fireEvent.click(screen.getByRole("button", { name: "Track wallet" }));
  expect(await screen.findByText(/valid Solana wallet address/)).toBeInTheDocument();
  expect(calls.some((c) => c.init?.method === "POST")).toBe(false);
});

test("alerts page lists unsupported wallet alerts with reasons", async () => {
  mockFetch({
    "/api/status": () => STATUS,
    "/api/alerts/rules": () => ({ telegram_configured: false, rules: [{ alert_type: "new_peak", description: "Called token reaches a new peak multiple", enabled: false, params: { min_multiple: 2 } }], unsupported: [{ alert_type: "wallet_cluster", reason: "needs timestamps" }] }),
    "/api/alerts/history": () => [],
  });
  renderAt("/alerts");
  expect(await screen.findByText("Called token reaches a new peak multiple")).toBeInTheDocument();
  expect(screen.getByText(/needs timestamps/)).toBeInTheDocument();
  expect(screen.getByText(/Telegram is not configured/)).toBeInTheDocument();
});


test("smart money lists discovered wallets with realized PnL and a follow button", async () => {
  mockFetch({
    "/api/status": () => STATUS,
    "/api/smart-wallets": () => ({ total: 1, formula: "Unrealized PnL is never scored.", providers: { solanatracker: { configured: true, requests_this_month: 12, monthly_budget: 2300, note: "" } },
      items: [{ wallet: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1", label: "Whale", identity_type: null, tags: ["kol"], realized_pnl: 40000, unrealized_pnl: 5,
        invested: 80000, roi: 50, win_rate: 62.5, closed_positions: 40, tokens_traded: 60, total_trades: 400, last_trade_at: null, first_collected_at: null,
        detail_level: "summary", score: 81.2, factors: { profit: 35 }, not_ranked_reason: null, tracked: false }] }),
  });
  renderAt("/smart-money");
  expect(await screen.findByText("$40.0K")).toBeInTheDocument();
  expect(screen.getByText("62.5%")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Follow" })).toBeInTheDocument();
  expect(screen.getByText(/12 \/ 2,300 requests/)).toBeInTheDocument();
});
