import { withDatabase } from "@/db/database";
import { receiptMarkup } from "@/domain/receipt-layout";
import { renderReceipt } from "@/modules/receipt-export";
import { getReceipt, receiptAssets } from "@/modules/receipts";
import { sessionToken } from "../../../session";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const format = new URL(request.url).searchParams.get("format");
  if (format !== "pdf" && format !== "png") return new Response("请选择 PDF 或 PNG", { status: 400 });
  const { id } = await params;
  const source = withDatabase((sql) => sql.transaction(() => {
    const receipt = getReceipt(sql, id);
    if (!receipt) return null;
    const assets = receiptAssets(sql, receipt.snapshot);
    return { number: receipt.number, markup: receiptMarkup({ data: receipt.snapshot, number: receipt.number, issuedDate: receipt.issued_date,
      presentation: { language: receipt.language, showTotals: Boolean(receipt.show_totals), showStamp: Boolean(receipt.show_stamp) },
      voided: Boolean(receipt.voided_at), ...assets }) };
  }).deferred());
  if (!source) return new Response("未找到凭证", { status: 404 });
  try {
    const content = await renderReceipt(source.markup, format);
    return new Response(new Uint8Array(content), { headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "image/png", "Content-Disposition": `attachment; filename="${source.number}.${format}"`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    console.error("Receipt rendering failed", error instanceof Error ? error.name : "UnknownError");
    return new Response("导出失败，请检查本机 Chromium 安装及应用日志", { status: 500 });
  }
}
