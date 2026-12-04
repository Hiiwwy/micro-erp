import { withDatabase } from "@/db/database";
import { readReport, reportCsv, reportFilters, reportTypes } from "@/modules/reports";
import { reportSpreadsheet } from "@/modules/report-spreadsheet";
import { sessionToken } from "../../session";

export async function GET(request: Request) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const filters = reportFilters(params);
  const format = params.format === "xlsx" ? "xlsx" : "csv";
  const report = withDatabase((sql) => sql.transaction(() => readReport(sql, filters)).deferred());
  const content = format === "xlsx" ? new Uint8Array(await reportSpreadsheet(report, reportTypes[filters.type], filters.start, filters.end)) : reportCsv(report);
  return new Response(content, { headers: {
    "Content-Type": format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="micro-erp-${filters.type}-${filters.end}.${format}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}
