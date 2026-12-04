import { BusinessError } from "./money";

export const materialCsvMaxBytes = 1024 * 1024;
export const materialCsvMaxRows = 1000;
const maxColumns = 64;
export const csvTextEncoding = "Micro ERP 文本转义";

export const materialCsvFields = {
  sku: { label: "物料编号", aliases: ["编号", "sku"] },
  name: { label: "物料名称", aliases: ["名称", "物料", "name"] },
  unit: { label: "计量单位", aliases: ["单位", "unit"] },
  digits: { label: "数量小数位", aliases: ["数量精度", "digits", "quantity_digits"] },
  safety: { label: "安全库存", aliases: ["safety"] },
  model: { label: "型号", aliases: ["元器件型号", "model"] },
  manufacturer: { label: "制造商", aliases: ["厂商", "manufacturer"] },
  packaging: { label: "封装", aliases: ["packaging", "package"] },
  specs: { label: "规格参数", aliases: ["规格", "specs"] },
  category: { label: "物料分类", aliases: ["分类", "category"] },
  location: { label: "库位", aliases: ["存放位置", "location"] },
  supplier: { label: "供应商", aliases: ["供应商名称", "供应商编号", "supplier", "supplierid"] },
  datasheet: { label: "Datasheet 链接", aliases: ["datasheet", "datasheet链接"] },
  note: { label: "备注", aliases: ["note"] },
} as const;

export type MaterialCsvField = keyof typeof materialCsvFields;
export type MaterialCsvMapping = Record<MaterialCsvField, number | null>;
export type MaterialCsvValues = Record<MaterialCsvField, string>;
export const materialCsvColumns = Object.keys(materialCsvFields) as MaterialCsvField[];
type CsvRow = { line: number; cells: string[] };

export function readMaterialCsv(content: string) {
  if (new TextEncoder().encode(content).byteLength > materialCsvMaxBytes) {
    throw new BusinessError("CSV 文件不能超过 1 MiB");
  }
  if (content.includes("\0")) throw new BusinessError("CSV 包含无效字符，请另存为 UTF-8 CSV");

  const source = content.replace(/^\ufeff/, "");
  const records: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let line = 1;
  let recordLine = 1;
  let state: "start" | "text" | "quoted" | "closed" = "start";

  function finishCell() {
    cells.push(cell);
    if (cells.length > maxColumns) throw new BusinessError(`第 ${recordLine} 行超过 ${maxColumns} 列`);
    cell = "";
    state = "start";
  }

  function finishRow() {
    finishCell();
    if (cells.some((value) => value.trim())) {
      records.push({ line: recordLine, cells });
      if (records.length > materialCsvMaxRows + 1) throw new BusinessError(`每次最多导入 ${materialCsvMaxRows} 条，请拆分文件`);
    }
    cells = [];
  }

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (state === "quoted") {
      if (char === '"' && next === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        state = "closed";
      } else {
        cell += char;
        if (char === "\n" || (char === "\r" && next !== "\n")) line += 1;
      }
    } else if (char === ",") {
      finishCell();
    } else if (char === "\r" || char === "\n") {
      finishRow();
      if (char === "\r" && next === "\n") index += 1;
      line += 1;
      recordLine = line;
    } else if (char === '"' && state === "start") {
      state = "quoted";
    } else if (char === '"' || state === "closed") {
      throw new BusinessError(`第 ${line} 行的 CSV 引号格式不正确`);
    } else {
      cell += char;
      state = "text";
    }
  }

  if (state === "quoted") throw new BusinessError(`第 ${recordLine} 行的 CSV 引号未闭合`);
  if (cell || cells.length || state === "closed") finishRow();
  const [header, ...rows] = records;
  if (!header) throw new BusinessError("CSV 缺少表头");
  return { headers: header.cells.map((value) => value.trim()), rows };
}

export function suggestMaterialCsvMapping(headers: string[]): MaterialCsvMapping {
  const names = headers.map((value) => value.toLocaleLowerCase("zh-CN"));
  const pairs = materialCsvColumns.map((key) => {
    const column = materialCsvFields[key];
    const index = names.findIndex((value) => [column.label.toLocaleLowerCase("zh-CN"), ...column.aliases].includes(value));
    return [key, index < 0 ? null : index];
  });
  return Object.fromEntries(pairs) as MaterialCsvMapping;
}

const unsafeText = /^(?:\s*[=+@\-＝＋＠－]|[\t\r\n]|')/;

export function decodeMaterialCsvText(value: string, protectedText: boolean) {
  return protectedText && value.startsWith("'") && unsafeText.test(value.slice(1)) ? value.slice(1) : value;
}

export function writeMaterialCsv(rows: MaterialCsvValues[]) {
  const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  const header = [...materialCsvColumns.map((key) => materialCsvFields[key].label), csvTextEncoding].map(quote).join(",");
  const lines = rows.map((row) => [...materialCsvColumns.map((key) => unsafeText.test(row[key]) ? "'" + row[key] : row[key]), "v1"].map(quote).join(","));
  return "\ufeff" + [header, ...lines].join("\r\n") + "\r\n";
}
