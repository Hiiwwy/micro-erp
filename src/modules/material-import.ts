import { createHash, randomUUID } from "node:crypto";
import type { z } from "zod";
import type { Sqlite } from "../db/database";
import { csvTextEncoding, decodeMaterialCsvText, materialCsvColumns, materialCsvFields, readMaterialCsv, writeMaterialCsv,
  type MaterialCsvField, type MaterialCsvMapping, type MaterialCsvValues } from "../domain/material-csv";
import { BusinessError } from "../domain/money";
import { parseQuantity, quantityText } from "../domain/quantity";
import { runCommand } from "./commands";
import { materialFields, saveMaterial } from "./inventory";

type MaterialInput = z.infer<typeof materialFields>;
export type MaterialCsvPreview = {
  rows: { line: number; values: MaterialCsvValues; errors: string[] }[];
  errorRows: number;
  digest: string;
};

function validateMapping(raw: unknown, width: number) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BusinessError("请选择 CSV 字段映射");
  const selected = raw as Record<string, unknown>;
  const pairs = materialCsvColumns.map((key) => {
    const column = selected[key] ?? null;
    if (column !== null && (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= width)) {
      throw new BusinessError("字段映射包含不存在的列");
    }
    return [key, column] as const;
  });
  const mapping = Object.fromEntries(pairs) as MaterialCsvMapping;
  if (mapping.sku === null || mapping.name === null) throw new BusinessError("请映射物料编号和物料名称");
  const used = pairs.flatMap(([, column]) => column === null ? [] : [column]);
  if (new Set(used).size !== used.length) throw new BusinessError("同一列只能映射到一个物料字段");
  return mapping;
}

function suppliers(sql: Sqlite) {
  return sql.prepare<[], { id: string; name: string }>(`
    SELECT c.id,c.name FROM contacts c JOIN contact_roles r ON r.contact_id=c.id WHERE r.role='supplier'
  `).all();
}

function prepareMaterialImport(sql: Sqlite, content: string, rawMapping: unknown) {
  const { headers, rows } = readMaterialCsv(content);
  if (!rows.length) throw new BusinessError("CSV 没有可导入的物料");
  const mapping = validateMapping(rawMapping, headers.length);
  const protectedColumn = headers.indexOf(csvTextEncoding);
  const knownSuppliers = suppliers(sql);
  const supplierIds = new Set(knownSuppliers.map(({ id }) => id));
  const supplierNames = new Map<string, string[]>();
  for (const { id, name } of knownSuppliers) supplierNames.set(name, [...(supplierNames.get(name) ?? []), id]);
  const existingSku = sql.prepare<[string], { id: string }>("SELECT id FROM materials WHERE sku=?");

  const decoded = rows.map(({ line, cells }) => {
    const protectedText = protectedColumn >= 0 && cells[protectedColumn] === "v1";
    const values = Object.fromEntries(materialCsvColumns.map((key) => {
      const column = mapping[key];
      const raw = column === null ? "" : (cells[column] ?? "");
      return [key, decodeMaterialCsvText(raw, protectedText).trim()];
    })) as MaterialCsvValues;
    values.unit ||= "件";
    values.digits ||= "0";
    values.safety ||= "0";
    return { line, values, width: cells.length };
  });
  const occurrences = new Map<string, number>();
  for (const { values: { sku } } of decoded) occurrences.set(sku, (occurrences.get(sku) ?? 0) + 1);

  const inputs: MaterialInput[] = [];
  const previews = decoded.map(({ line, values, width }) => {
    const errors: string[] = [];
    if (width !== headers.length) errors.push(`该行有 ${width} 列，表头有 ${headers.length} 列`);
    if (values.sku && existingSku.get(values.sku)) errors.push("物料编号已存在");
    if (values.sku && (occurrences.get(values.sku) ?? 0) > 1) errors.push("物料编号在文件内重复");
    const { supplier, ...fields } = values;
    const matches = supplierNames.get(supplier) ?? [];
    let supplierId = "";
    if (supplierIds.has(supplier)) supplierId = supplier;
    else if (matches.length === 1) supplierId = matches[0];
    else if (supplier) errors.push(matches.length ? "供应商名称重复，请填写供应商 ID" : "找不到供应商档案");
    const material = materialFields.safeParse({ ...fields, supplierId, id: "" });
    if (!material.success) {
      for (const issue of material.error.issues) {
        const key = issue.path[0] === "supplierId" ? "supplier" : issue.path[0] as MaterialCsvField;
        const label = materialCsvFields[key]?.label ?? "物料资料";
        const required = (key === "sku" || key === "name") && !values[key];
        const message = key === "digits" ? "请输入 0 至 6" : key === "safety" ? "请输入非负数量" :
          key === "datasheet" ? "请填写 HTTP 或 HTTPS 链接，最多 300 字符" : required ? "不能为空" : "内容超出允许长度";
        errors.push(`${label}：${message}`);
      }
    } else {
      try {
        parseQuantity(material.data.safety, Number(material.data.digits));
      } catch (error) {
        if (!(error instanceof BusinessError)) throw error;
        errors.push(`安全库存：${error.message}`);
      }
      inputs.push(material.data);
    }
    return { line, values, errors };
  });

  const errorRows = previews.filter(({ errors }) => errors.length).length;
  const digest = errorRows ? "" : createHash("sha256").update(JSON.stringify({ content, mapping, inputs })).digest("hex");
  return { preview: { rows: previews, errorRows, digest }, inputs };
}

export function previewMaterialImport(sql: Sqlite, content: string, mapping: unknown): MaterialCsvPreview {
  return sql.transaction(() => prepareMaterialImport(sql, content, mapping).preview).deferred();
}

export function commitMaterialImport(sql: Sqlite, requestKey: string, content: string, mapping: unknown, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new BusinessError("请先核对导入预览");
  const sourceHash = createHash("sha256").update(content).digest("hex");
  const auditInput = { type: "import_materials", sourceHash, digest };
  return runCommand(sql, requestKey, auditInput, () => {
    const { preview, inputs } = prepareMaterialImport(sql, content, mapping);
    if (preview.errorRows || preview.digest !== digest) throw new BusinessError("文件、字段映射或账套数据已有变化，请重新预览");
    for (const input of inputs) saveMaterial(sql, { ...input, type: "save_material" });
    return { id: randomUUID(), label: `已导入 ${inputs.length} 条物料`, href: "/inventory" };
  });
}

export function materialCsvExport(sql: Sqlite) {
  const knownSuppliers = suppliers(sql);
  const names = new Map(knownSuppliers.map(({ id, name }) => [id, name]));
  const nameCounts = new Map<string, number>();
  for (const { name } of knownSuppliers) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const rows = sql.prepare<[], Omit<MaterialCsvValues, "digits" | "safety" | "supplier"> & {
    digits: bigint; safety: bigint; supplier: string | null;
  }>(`
    SELECT sku,name,unit,quantity_digits AS digits,safety_micro AS safety,model,manufacturer,package AS packaging,
      specs,category,location,supplier_id AS supplier,datasheet,note FROM materials WHERE archived=0 ORDER BY sku
  `).all();
  return writeMaterialCsv(rows.map((row) => {
    const name = names.get(row.supplier ?? "") ?? "";
    const supplier = nameCounts.get(name) === 1 ? name : row.supplier ?? "";
    return { ...row, digits: String(row.digits), safety: quantityText(row.safety), supplier };
  }));
}
