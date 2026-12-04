import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { applyMigrations, openSqlite } from "../src/db/database";
import { readMaterialCsv, suggestMaterialCsvMapping } from "../src/domain/material-csv";
import { runProcurementCommand } from "../src/modules/procurement";
import { runInventoryCommand } from "../src/modules/inventory";
import { commitMaterialImport, materialCsvExport, previewMaterialImport } from "../src/modules/material-import";

const mappingFor = (content: string) => suggestMaterialCsvMapping(readMaterialCsv(content).headers);

it("maps a UTF-8 CSV, preserves multiline values and formula-like text, and imports only material archives", () => {
  const sql = openSqlite(":memory:");
  try {
    applyMigrations(sql);
    const supplier = runProcurementCommand(sql, randomUUID(), { type: "new_supplier", name: "元件供货商", person: "", phone: "",
      email: "", region: "", address: "", currency: "CNY", terms: "", note: "" }).id;
    const content = '\ufeffPart,中文名称,数量小数位,安全库存,备注,供应商\r\n' +
      '-X1,"传感器, 一号",2,1.25,"第一行\r\n第二行有""引号""",元件供货商\r\n' +
      '00002,线束,0,3,"=formula",\r\n';
    const mapping = { ...mappingFor(content), sku: 0, name: 1 };
    const preview = previewMaterialImport(sql, content, mapping);
    expect(preview.errorRows).toBe(0);
    expect(preview.rows.map(({ line }) => line)).toEqual([2, 4]);
    expect(sql.prepare("SELECT count(*) AS n FROM materials").get()).toEqual({ n: 0n });
    const key = randomUUID();
    const result = commitMaterialImport(sql, key, content, mapping, preview.digest);
    expect(commitMaterialImport(sql, key, content, mapping, preview.digest)).toEqual(result);
    expect(sql.prepare("SELECT sku,safety_micro,supplier_id FROM materials ORDER BY sku").all()).toEqual([
      { sku: "-X1", safety_micro: 1_250_000n, supplier_id: supplier },
      { sku: "00002", safety_micro: 3_000_000n, supplier_id: null },
    ]);
    expect(sql.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='import_materials'").get()).toEqual({ n: 1n });
    expect(sql.prepare("SELECT count(*) AS n FROM inventory_movements").get()).toEqual({ n: 0n });
    expect(sql.prepare("SELECT count(*) AS n FROM transactions").get()).toEqual({ n: 0n });

    const exported = materialCsvExport(sql);
    expect(exported).toContain('"\'-X1"');
    expect(exported).toContain('"\'=formula"');
    const restored = previewMaterialImport(sql, exported, mappingFor(exported));
    expect(restored.rows.map(({ values }) => [values.sku, values.note])).toEqual([
      ["-X1", '第一行\r\n第二行有"引号"'], ["00002", "=formula"],
    ]);
    expect(restored.errorRows).toBe(2);
  } finally {
    sql.close();
  }
});

it("rejects incomplete mapping, invalid precision and duplicates, and rechecks the batch after preview", () => {
  const sql = openSqlite(":memory:");
  try {
    applyMigrations(sql);
    expect(() => readMaterialCsv('物料编号,名称\nA,"未闭合')).toThrow(/第 2 行/);
    const bad = "物料编号,名称,数量小数位,安全库存\nA,甲,0,1.2\nA,乙,0,1\nC,丙,0";
    const mapping = mappingFor(bad);
    expect(() => previewMaterialImport(sql, bad, { ...mapping, name: mapping.sku })).toThrow(/只能映射/);
    expect(() => previewMaterialImport(sql, bad, { ...mapping, name: null })).toThrow(/请映射/);
    const invalid = previewMaterialImport(sql, bad, mapping);
    expect(invalid.rows.map(({ errors }) => errors.join(" "))).toEqual([
      expect.stringMatching(/重复.*0 位/), expect.stringMatching(/重复/), expect.stringMatching(/该行有 3 列/),
    ]);
    expect(invalid.digest).toBe("");
    const valid = "物料编号,物料名称\nNEW-1,甲\nRACE-2,乙";
    const validMap = mappingFor(valid);
    const preview = previewMaterialImport(sql, valid, validMap);
    const inserted = runInventoryCommand(sql, randomUUID(), { type: "save_material", id: "", sku: "RACE-2", name: "其他入口新增",
      unit: "件", digits: "0", safety: "0", model: "", manufacturer: "", packaging: "", specs: "", category: "", location: "",
      supplierId: "", datasheet: "", note: "" });
    expect(() => commitMaterialImport(sql, randomUUID(), valid, validMap, preview.digest)).toThrow(/重新预览/);
    expect(sql.prepare("SELECT id FROM materials").all()).toEqual([{ id: inserted.id }]);
    expect(sql.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='import_materials'").get()).toEqual({ n: 0n });
  } finally {
    sql.close();
  }
});
