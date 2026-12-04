import writeExcelFile from "write-excel-file/node";
import type { Report } from "./reports";

export async function reportSpreadsheet(report: Report, title: string, start: string, end: string) {
  const header = report.columns.map((column) => ({ value: column.label, fontWeight: "bold" as const }));
  const rows = report.rows.map((row) => row.map((value, index) => {
    const decimal = /^-?\d+(?:\.(\d+))?$/.exec(value);
    const digits = value.replace(/[^0-9]/g, "").replace(/^0+/, "").length;
    if (report.columns[index].numeric && decimal && digits <= 15) {
      const precision = decimal[1]?.length || 0;
      return { value: Number(value), format: precision ? `#,##0.${"0".repeat(precision)}` : "#,##0" };
    }
    return { type: String, value, ...(report.columns[index].numeric ? { align: "right" as const } : {}) };
  }));

  return writeExcelFile([
    { sheet: title, data: [header, ...rows], stickyRowsCount: 1, columns: report.columns.map((column) => ({ width: Math.max(14, column.label.length * 2) })) },
    { sheet: "报表口径", columns: [{ width: 15 }, { width: 90 }], data: [
      [{ value: "起始日" }, { value: start }],
      [{ value: "截至日" }, { value: end }],
      [{ value: "统计口径" }, { value: report.note, wrap: true }],
      [{ value: "精度" }, { value: "超过 Excel 数字精度的值按文本保留全部位数。", wrap: true }],
    ] },
  ]).toBuffer();
}
