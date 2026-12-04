import { fmtDate } from "@/lib/time";

const LABELS: Record<string, (d: Record<string, unknown>) => string> = {
  account_created: () => "Account created",
  discovery_started: () => "Started project discovery",
  discovery_completed: (d) => `Discovery finished: ${d.new ?? 0} new, ${d.updated ?? 0} already known${Object.keys((d.errors as object) ?? {}).length ? " (some sources had errors)" : ""}`,
  research_completed: (d) => `Research report completed (${d.sources ?? 0} source${d.sources === 1 ? "" : "s"}${d.generated_by === "rules" ? ", facts only" : ""})`,
  project_scored: (d) => `Scored ${d.score} (${String(d.priority).replace("_", " ")})`,
  status_changed: (d) => `Status: ${String(d.from).replace("_", " ")} → ${String(d.to).replace("_", " ")}${d.reason ? ` (${d.reason})` : ""}`,
  pitch_generated: (d) => `Wrote a ${d.channel} pitch for ${d.project}${d.issues ? ` (${d.issues} item(s) to check)` : ""}`,
  message_approved: () => "Approved a message",
  message_sent: (d) => `Sent ${d.kind} via ${d.channel} to ${d.to}${d.automated ? " (scheduled)" : ""}`,
  message_sent_manually: (d) => `Marked a ${d.channel} message as sent manually`,
  message_failed: (d) => `Sending failed: ${d.error}`,
  message_discarded: () => "Discarded a message",
  reply_received: (d) => `Reply received via ${d.channel}: ${String(d.category).replace("_", " ")}`,
  reply_reclassified: (d) => `Reply re-classified as ${String(d.category).replace("_", " ")}`,
  opt_out_recorded: () => "Opt-out recorded: no further contact",
  opt_out_removed: () => "Opt-out removed",
  followup_prepared: (d) => `Prepared follow-up #${d.number} for ${d.project}`,
  command_submitted: (d) => `Instruction: "${String(d.text).slice(0, 90)}"`,
  command_planned: (d) => `Planned instruction (${d.intent}, ${d.planner} planner)`,
  command_cancelled: () => "Cancelled an instruction",
  task_failed: (d) => `Task "${d.type}" failed: ${d.error}`,
  emergency_stop_on: () => "EMERGENCY STOP turned on",
  emergency_stop_off: () => "Emergency stop turned off",
  integration_connected: (d) => `Connected ${d.provider}${d.account ? ` (${d.account})` : ""}`,
  integration_disconnected: (d) => `Disconnected ${d.provider}`,
  telegram_chat_started: (d) => `Someone started your Telegram bot${d.linked ? " (linked to a contact)" : ""}`,
};

export function activityText(action: string, details: Record<string, unknown>) {
  return LABELS[action]?.(details) ?? action.replace(/_/g, " ");
}

export function ActivityList({ items }: { items: { id: string | number; actor: string; action: string; details: Record<string, unknown>; created_at: Date }[] }) {
  if (!items.length) return <p className="text-sm text-slate-500">Nothing yet.</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((a) => (
        <li key={a.id} className="flex gap-3 py-2 text-sm">
          <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${a.actor === "ai" ? "bg-brand-500" : a.actor === "user" ? "bg-sky-500" : "bg-slate-400"}`} />
          <div className="min-w-0 flex-1">
            <div className="text-slate-800">{activityText(a.action, a.details)}</div>
            <div className="text-xs text-slate-500">{fmtDate(a.created_at)} · {a.actor === "ai" ? "NEXUS AI" : a.actor === "user" ? "You" : "Background"}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}
