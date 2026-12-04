import { NextResponse } from "next/server";
import { sqlAdmin } from "@/lib/db";

export async function GET() {
  try { await sqlAdmin()`select 1`; return NextResponse.json({ ok: true }); }
  catch { return NextResponse.json({ ok: false, error: "database unreachable" }, { status: 503 }); }
}
