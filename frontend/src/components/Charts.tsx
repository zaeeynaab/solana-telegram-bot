import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Empty } from "./ui";

const AXIS = { stroke: "#5b6b82", fontSize: 11 };
const TOOLTIP = { contentStyle: { background: "#121a27", border: "1px solid #24324a", borderRadius: 8, color: "#dbe4f0" } };

export function ActivityChart({ data, height = 220 }: { data: { date: string; calls: number; smart_money: number }[]; height?: number }) {
  if (!data.length) return <Empty>No calls in this period.</Empty>;
  return (
    <div style={{ width: "100%", height }} aria-label="Call activity chart">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 8, right: -8, left: -16, bottom: 0 }}>
          <CartesianGrid stroke="#1b2638" vertical={false} />
          <XAxis dataKey="date" tick={AXIS} tickFormatter={(d: string) => d.slice(5)} />
          <YAxis yAxisId="calls" tick={AXIS} allowDecimals={false} />
          <YAxis yAxisId="sm" orientation="right" tick={AXIS} allowDecimals={false} />
          <Tooltip {...TOOLTIP} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar yAxisId="calls" dataKey="calls" name="CORESIGHT calls (left axis)" fill="#4f8cff" radius={[3, 3, 0, 0]} />
          <Bar yAxisId="sm" dataKey="smart_money" name="Smart-money wallets at call (right axis)" fill="#22c58b" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function HistoryChart({ data, height = 200 }: { data: { collected_at: string; peak_multiple: number | null; current_multiple: number | null }[]; height?: number }) {
  const rows = data.filter((d) => d.peak_multiple !== null || d.current_multiple !== null).map((d) => ({ ...d, t: d.collected_at.slice(5, 16).replace("T", " ") }));
  if (!rows.length) return <Empty>No measured outcome snapshots yet.</Empty>;
  return (
    <div style={{ width: "100%", height }} aria-label="Outcome history chart">
      <ResponsiveContainer>
        <LineChart data={rows} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
          <CartesianGrid stroke="#1b2638" vertical={false} />
          <XAxis dataKey="t" tick={AXIS} />
          <YAxis tick={AXIS} />
          <Tooltip {...TOOLTIP} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Line type="monotone" dataKey="peak_multiple" name="Peak multiple" stroke="#22c58b" dot />
          <Line type="monotone" dataKey="current_multiple" name="Current multiple" stroke="#f5b84a" dot />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
