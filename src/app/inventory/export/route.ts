import { withDatabase } from "@/db/database";
import { writeMaterialCsv } from "@/domain/material-csv";
import { materialCsvExport } from "@/modules/material-import";
import { sessionToken } from "../../session";

export async function GET(request: Request) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const template = new URL(request.url).searchParams.get("template") === "1";
  const content = template ? writeMaterialCsv([]) : withDatabase((sql) => sql.transaction(() => materialCsvExport(sql)).deferred());
  return new Response(content, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="micro-erp-${template ? "material-template" : "materials"}.csv"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}
