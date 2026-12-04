import { CronExpressionParser } from "cron-parser";
import { TIMEZONE } from "./env";

export function nextRun(cron: string, tz = TIMEZONE, from = new Date()): Date {
  return CronExpressionParser.parse(cron, { tz, currentDate: from }).next().toDate();
}

export function isValidCron(cron: string): boolean {
  try { CronExpressionParser.parse(cron, { tz: TIMEZONE }); return cron.trim().split(/\s+/).length === 5; } catch { return false; }
}
