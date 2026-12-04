import { withDatabase } from "@/db/database";
import { commercialMarkup } from "@/domain/commercial";
import { commercialDocument, commercialLogo } from "@/modules/commercial";
import { renderReceipt } from "@/modules/receipt-export";
import { sessionToken } from "../../../session";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const format = new URL(request.url).searchParams.get("format");
  if (format !== "pdf" && format !== "png") return new Response("请选择 PDF 或 PNG", { status: 400 });
  const { id } = await params;
  const source = withDatabase((sql) => sql.transaction(() => {
    const doc = commercialDocument(sql, id);
    return doc && { number: doc.number, html: commercialMarkup(doc.snapshot, doc.type, doc.number, doc.issued_date, commercialLogo(sql, doc.snapshot), Boolean(doc.voided_at), doc.reversed) };
  }).deferred());
  if (!source) return new Response("找不到单据", { status: 404 });
  try {
    const content = await renderReceipt(source.html, format);
    return new Response(new Uint8Array(content), { headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "image/png",
      "Content-Disposition": `attachment; filename="${source.number}.${format}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    console.error("Commercial document rendering failed", error instanceof Error ? error.name : "UnknownError");
    return new Response("导出失败，请检查本机 Chromium 安装及应用日志", { status: 500 });
  }
}
