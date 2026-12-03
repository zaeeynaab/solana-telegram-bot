export type Outcome = {
  status: string | null;
  peak_multiple: number | null;
  peak_market_cap: number | null;
  peak_at: string | null;
  current_multiple: number | null;
  measured_at: string | null;
};

export type CallData = {
  called_at: string | null;
  visible_at: string | null;
  tier: number | null;
  market_cap_at_call: number | null;
  liquidity_at_call: number | null;
  holders_at_call: number | null;
  alpha_score: number | null;
  rug_ratio: number | null;
  bundler_rate: number | null;
  top10_rate: number | null;
  smart_money_count: number | null;
  outcome: Outcome;
  source_updated_at: string | null;
  first_collected_at: string | null;
  last_collected_at: string | null;
};

export type TokenRow = { mint: string; symbol: string | null; name: string | null; source: string; call: CallData | null };

export type NarrativeStats = {
  id: number;
  name: string;
  description: string | null;
  is_custom: boolean;
  keywords: string[];
  token_count: number;
  called_token_count: number;
  calls_24h: number;
  calls_7d: number;
  measured_calls: number;
  hit_rate: number | null;
  avg_peak_multiple: number | null;
  best_peak_multiple: number | null;
  smart_money_total: number | null;
  tokens_with_smart_money: number;
  avg_alpha_score: number | null;
  last_call_at: string | null;
  timeline: { date: string; calls: number; smart_money: number }[];
};

export type SmartWalletRow = {
  wallet: string;
  label: string | null;
  coresight_score: number | null;
  calls_traded: number | null;
  total_realized_profit_usd: number | null;
  avg_realized_profit_per_call: number | null;
  tags: string[];
  flags: string[];
  first_collected_at: string | null;
  last_checked_at: string | null;
  ranked: boolean;
  score: number | null;
  factors: Record<string, number> | null;
  not_ranked_reason: string | null;
  tracked?: boolean;
};

export type TrackedWallet = {
  address: string;
  name: string | null;
  following: boolean;
  created_at: string;
  labels: string[];
  notes: { id: number; body: string; created_at: string }[];
  smart_wallet: { label: string | null; total_profit_usd: number | null; calls_traded: number | null; score: number | null } | null;
  activity_available: boolean;
  activity_notice: string;
  pnl_available?: boolean;
} & Partial<WalletIntel>;

export type WalletTradeRow = {
  signature: string; mint: string; symbol: string | null; side: "buy" | "sell"; token_amount: number | null;
  quote_amount: number | null; quote_symbol: string | null; protocol: string | null; block_time: string;
};

export type WalletIntel = {
  profile: {
    realized_pnl: number | null; unrealized_pnl: number | null; win_rate: number | null; roi: number | null;
    tokens_traded: number | null; total_trades: number | null; closed_positions: number | null;
    score: number | null; factors: Record<string, number> | null; not_ranked_reason: string | null;
    tags: string[]; label: string | null; last_trade_at: string | null; detail_level: string; avg_hold_secs: number | null;
  } | null;
  profile_history: { collected_at: string; realized_pnl: number | null; win_rate: number | null }[];
  token_entries: { mint: string; symbol: string | null; first_buy_at: string | null; last_trade_at: string | null; buy_usd: number | null;
    sell_usd: number | null; token_total: number | null; roi: number | null; holding: boolean | null; called_by_coresight: boolean }[];
  trades: WalletTradeRow[];
  clusters: { id: number; mint: string; label: string; window_minutes: number; wallet_count: number; entry_at: string; detected_at: string }[];
  narratives: string[];
};
