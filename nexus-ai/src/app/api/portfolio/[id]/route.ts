import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/lib/auth";
import { withUser } from "@/lib/db";

export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new NextResponse("Not found", { status: 404 });
  const [f] = await withUser(user.id, (tx) => tx<{ file_name: string; file_mime: string; file_data: Buffer }[]>`select file_name, file_mime, file_data from portfolio_items where id = ${id} and file_data is not null`);
  if (!f) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(f.file_data), { headers: { "content-type": f.file_mime, "content-disposition": `inline; filename="${f.file_name.replace(/"/g, "")}"`, "x-content-type-options": "nosniff" } });
}
