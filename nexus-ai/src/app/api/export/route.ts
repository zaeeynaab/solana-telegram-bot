import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";

// Download everything stored for the signed-in user (credentials are excluded).
export async function GET() {
  const user = await getUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  const data = await withUser(user.id, async (tx) => {
    const q = async (table: string, cols = "*") => tx.unsafe(`select ${cols} from ${table}`);
    const out = {
      exported_at: new Date().toISOString(), account: { email: user.email, name: user.name },
      profile: await q("profiles"), settings: await q("settings"),
      portfolio_items: await q("portfolio_items", "id, title, description, url, kind, file_name, file_mime, file_size, approved_for_sharing, created_at"),
      integrations: await q("integrations", "provider, status, account_label, connected_at"),
      projects: await q("projects"), evidence: await q("evidence"), research_reports: await q("research_reports"), contacts: await q("contacts"),
      opt_outs: await q("opt_outs"), campaigns: await q("campaigns"), conversations: await q("conversations"), messages: await q("messages"),
      commands: await q("commands"), schedules: await q("schedules"), activity_log: await q("activity_log"), ai_usage: await q("ai_usage"),
    };
    await logActivity(tx, user.id, "user", "data_exported");
    return out;
  });
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="nexus-ai-export-${new Date().toISOString().slice(0, 10)}.json"` },
  });
}
