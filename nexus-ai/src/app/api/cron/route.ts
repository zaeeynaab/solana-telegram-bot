import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { timingSafeEqualStr } from "@/lib/crypto";
import { tickSchedules } from "@/worker/runner";
import { runNextTask } from "@/lib/tasks";

// Optional: lets an external scheduler drive background work when the app is hosted without a
// long-running process. Call POST /api/cron with header "x-cron-secret: <CRON_SECRET>" every few minutes.
export async function POST(req: NextRequest) {
  if (!env.CRON_SECRET || !timingSafeEqualStr(req.headers.get("x-cron-secret") ?? "", env.CRON_SECRET)) return new NextResponse("Unauthorized", { status: 401 });
  const started = Date.now();
  await tickSchedules();
  let ran = 0;
  while (Date.now() - started < 45_000 && (await runNextTask("cron"))) ran++;
  return NextResponse.json({ ok: true, tasksRun: ran });
}
