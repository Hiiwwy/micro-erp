import { withDatabase } from "@/db/database";
import { getAttachment } from "@/modules/receipts";
import { sessionToken } from "../../session";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const { id } = await params;
  const file = withDatabase((sql) => getAttachment(sql, id));
  if (!file) return new Response("未找到附件", { status: 404 });
  const filename = encodeURIComponent(Buffer.from(file.name).toString()).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return new Response(new Uint8Array(file.content), { headers: { "Content-Type": file.mime, "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
