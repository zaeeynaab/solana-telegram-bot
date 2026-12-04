import { TIMEZONE } from "./env";

/** Weekday (1=Mon..7=Sun) and HH:MM in the given time zone. */
export function zonedParts(d = new Date(), tz = TIMEZONE) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((p) => [p.type, p.value]));
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
  return { weekday, hhmm: `${parts.hour}:${parts.minute}`, date: `${parts.year}-${parts.month}-${parts.day}` };
}

/** UTC instant of local midnight today in the time zone. */
export function startOfZonedDay(d = new Date(), tz = TIMEZONE): Date {
  const { date } = zonedParts(d, tz);
  const guess = new Date(`${date}T00:00:00Z`);
  const offsetMin = (new Date(guess.toLocaleString("en-US", { timeZone: tz })).getTime() - new Date(guess.toLocaleString("en-US", { timeZone: "UTC" })).getTime()) / 60000;
  return new Date(guess.getTime() - offsetMin * 60000);
}

export function inSendWindow(s: { send_window_start: string; send_window_end: string; send_days: number[] }, d = new Date(), tz = TIMEZONE) {
  const { weekday, hhmm } = zonedParts(d, tz);
  return s.send_days.includes(weekday) && hhmm >= s.send_window_start && hhmm < s.send_window_end;
}

export function fmtDate(d: Date | string | null | undefined, withTime = true) {
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, day: "numeric", month: "short", year: "numeric", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) }).format(new Date(d));
}
