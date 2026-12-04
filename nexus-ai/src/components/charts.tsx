// Small, dependency-free SVG charts. Single series each (no dual axes), hover tooltips via <title>.

export function Funnel({ steps }: { steps: { label: string; value: number }[] }) {
  const max = Math.max(1, ...steps.map((s) => s.value));
  return (
    <ul className="space-y-2" role="list">
      {steps.map((s) => (
        <li key={s.label} className="grid grid-cols-[150px_1fr_48px] items-center gap-3 text-sm sm:grid-cols-[190px_1fr_56px]">
          <span className="text-slate-600">{s.label}</span>
          <span className="h-3 rounded-full bg-slate-100" title={`${s.label}: ${s.value}`}>
            <span className="block h-full rounded-full bg-brand-600" style={{ width: `${s.value ? Math.max(2, (s.value / max) * 100) : 0}%` }} />
          </span>
          <span className="text-right font-medium tabular-nums text-slate-800">{s.value}</span>
        </li>
      ))}
    </ul>
  );
}

export function DailyBars({ title, data, color = "#6a43f5" }: { title: string; data: { day: string; value: number }[]; color?: string }) {
  const W = 600, H = 140, pad = 24;
  const max = Math.max(1, ...data.map((d) => d.value));
  const bw = (W - pad) / Math.max(1, data.length);
  const total = data.reduce((n, d) => n + d.value, 0);
  return (
    <figure>
      <figcaption className="mb-1 flex justify-between text-xs text-slate-500"><span className="font-medium text-slate-700">{title}</span><span>{total} in 30 days</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="w-full" role="img" aria-label={`${title}: ${total} in the last 30 days`}>
        <line x1={pad} x2={W} y1={H} y2={H} stroke="#e2e8f0" />
        <text x={0} y={10} fontSize="10" fill="#64748b">{max}</text>
        <text x={0} y={H} fontSize="10" fill="#64748b">0</text>
        {data.map((d, i) => {
          const h = (d.value / max) * (H - 12);
          const x = pad + i * bw;
          return (
            <g key={d.day}>
              <rect x={x} y={0} width={bw} height={H} fill="transparent"><title>{`${d.day}: ${d.value}`}</title></rect>
              {d.value > 0 && <rect x={x + 1} y={H - h} width={Math.max(1, bw - 2)} height={h} rx={2} fill={color} pointerEvents="none" />}
              {(i === 0 || i === data.length - 1 || i % 7 === 0) && <text x={x + bw / 2} y={H + 13} fontSize="9" textAnchor="middle" fill="#64748b">{d.day.slice(5)}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
