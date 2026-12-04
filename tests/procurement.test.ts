import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { migrate, withDatabase } from "../src/db/database";
import { listCustomers, orderDetails, runOrderCommand } from "../src/modules/orders";
import { listPurchases, listSuppliers, purchaseItems, runProcurementCommand } from "../src/modules/procurement";
import { dashboard } from "../src/modules/queries";

it("shares a customer supplier record, calculates a draft precisely, and leaves ledgers unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "micro-erp-purchases-"));
  const date = "2026-02-25";
  try {
    migrate(root);
    withDatabase((sql) => {
      const customer = runOrderCommand(sql, randomUUID(), { type: "new_customer", name: "往来单位", person: "", phone: "", email: "", region: "", address: "", currency: "CNY", terms: "月结", note: "" });
      runProcurementCommand(sql, randomUUID(), { type: "supplier_role", id: customer.id });
      expect(listSuppliers(sql)[0]).toMatchObject({ id: customer.id, customer: 1n, archived: 0n });
      const order = runOrderCommand(sql, randomUUID(), { type: "create_order", customerId: customer.id, name: "项目", date, expected: "", note: "", confirm: true,
        items: [{ description: "项目服务", quantity: "1", unit: "100" }], plans: [] });
      const draft = { type: "purchase_draft", id: "", supplierId: customer.id, orderId: order.id, purpose: "project", date, freight: "2.00", extra: "0", note: "",
        items: [{ description: "锡膏", unitLabel: "千克", quantity: "1.25", price: "3.20" }] };
      const key = randomUUID();
      const purchase = runProcurementCommand(sql, key, draft);
      expect(runProcurementCommand(sql, key, draft)).toEqual(purchase);
      expect(listPurchases(sql, customer.id)).toMatchObject([{ id: purchase.id, order_id: order.id, total_minor: 600n, status: "draft" }]);
      expect(purchaseItems(sql, purchase.id)).toMatchObject([{ quantity_micro: 1_250_000n, unit_minor: 320n, line_minor: 400n }]);
      runProcurementCommand(sql, randomUUID(), { ...draft, id: purchase.id, freight: "2.01" });
      expect(listPurchases(sql, customer.id)).toMatchObject([{ id: purchase.id, number: purchase.label, total_minor: 601n }]);
      runProcurementCommand(sql, randomUUID(), { type: "supplier_status", id: customer.id, archived: true });
      expect(listCustomers(sql)[0].archived).toBe(0n);
      expect(() => runProcurementCommand(sql, randomUUID(), draft)).toThrow(/启用的供应商/);
      expect(orderDetails(sql, order.id)).toMatchObject({ occurred: 0n, paid: 0n });
      expect(dashboard(sql, "2026-02")).toMatchObject({ total: 0n, net: 0n, rows: [] });
    }, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
