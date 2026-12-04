import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, availableMigrations, migrate, openSqlite, withDatabase, type Sqlite } from "../src/db/database";
import { setPassword } from "../src/modules/auth";
import { restoreBackup } from "../src/modules/backup";
import { commercialDocument, commercialDraft, runCommercialCommand } from "../src/modules/commercial";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { orderDetails, receivables, runOrderCommand } from "../src/modules/orders";
import { dashboard, listFlows } from "../src/modules/queries";
import { getReceipt, receiptDraft, runReceiptCommand } from "../src/modules/receipts";
import { grossMargin, recognitionPeriod, runRecognitionCommand } from "../src/modules/recognition";

const date = "2026-01-20";
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "micro-erp-orders-"));
  migrate(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fixture(sql: Sqlite) {
  const accountId = runCashCommand(sql, randomUUID(), { type: "create_account", name: "银行卡", amount: "0", accountType: "bank", note: "", date }).id;
  const customerId = runOrderCommand(sql, randomUUID(), { type: "new_customer", name: "客户甲", person: "", phone: "", email: "", region: "", address: "", currency: "CNY", terms: "", note: "" }).id;
  const id = runOrderCommand(sql, randomUUID(), { type: "create_order", customerId, name: "控制板项目", date, expected: "", note: "", confirm: true,
    items: [{ description: "电路板", quantity: "100", unit: "100" }], plans: [{ label: "定金", due: date, amount: "5000" }, { label: "尾款", due: "2026-02-20", amount: "5000" }] }).id;
  return { accountId, id };
}

function receipt(sql: Sqlite, base: ReturnType<typeof fixture>, amount = "5000", key = randomUUID(), scheduleId = "") {
  return runOrderCommand(sql, key, { ...base, type: "order_receipt", date, amount, method: "bank", scheduleId, note: "" });
}

describe("orders, settlements and documents", () => {
  it("shows customer refunds by cash direction and applies currency precision to net account changes", () => withDatabase((sql) => {
    const setup = fixture(sql);
    const paid = receipt(sql, setup);
    const refund = runOrderCommand(sql, randomUUID(), { ...setup, type: "order_refund", date, paymentId: paid.id, amount: "200", method: "bank", note: "部分退款" });
    expect(listFlows(sql, { direction: "out" }).rows[0]).toMatchObject({ id: refund.id, linked_kind: "订单退款", changes: [{ amount_minor: -20_000n }] });
    const accountId = randomUUID();
    const transactionId = randomUUID();
    sql.prepare("INSERT INTO accounts VALUES (?,'美元账户','wise','USD',?,'active','')").run(accountId, date);
    sql.prepare(`INSERT INTO transactions (id,number,business_date,created_at,kind,original_currency,original_minor,note)
      VALUES (?,'TX-USD-FIXTURE',?,?,'other_in','USD',50000,'')`).run(transactionId, date, date);
    const entry = sql.prepare("INSERT INTO transaction_entries VALUES (?,?,?,'USD',?,?,'7.2',?)");
    entry.run(transactionId, 1, accountId, 50_000n, 360_000n, "other");
    entry.run(transactionId, 2, accountId, -1000n, -7200n, "fee");
    sql.prepare("INSERT INTO order_payments (transaction_id,order_id,method) VALUES (?,?,'bank')").run(transactionId, setup.id);
    expect(listFlows(sql, { accountId, direction: "in" }).rows[0]).toMatchObject({
      linked_kind: "客户收款", changes: [{ amount_minor: 49_000n, currency: "USD", digits: 2n }],
      lines: [{ amount_minor: 50_000n }, { amount_minor: -1000n, economic_kind: "fee" }],
    });
  }, root));

  it("issues quote and proforma snapshots without posting cash and preserves the original after a revision", () => withDatabase((sql) => {
    const { id } = fixture(sql);
    runReceiptCommand(sql, randomUUID(), { type: "studio_profile", name: "工作室", contact: "", logo: null, stamp: null, removeLogo: false, removeStamp: false });
    const quotation = commercialDraft(sql, id, "quotation");
    const proforma = commercialDraft(sql, id, "proforma");
    const issue = { command: "issue", orderId: id, type: "quotation", digest: quotation.digest };
    const quote = runCommercialCommand(sql, randomUUID(), issue);
    expect(runCommercialCommand(sql, randomUUID(), issue).id).toBe(quote.id);
    expect(quote.label).toMatch(/^QUO-/);
    expect(runCommercialCommand(sql, randomUUID(), { ...issue, type: "proforma", digest: proforma.digest }).label).toMatch(/^PI-/);
    runOrderCommand(sql, randomUUID(), { type: "amend_order", id, date, amount: "8900", note: "合同调整", cancel: false });
    expect(() => runCommercialCommand(sql, randomUUID(), issue)).toThrow(/刷新预览/);
    expect(commercialDocument(sql, quote.id)).toMatchObject({ snapshot: { total: "1000000" } });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM transactions").get()).toEqual({ count: 0n });
    runCommercialCommand(sql, randomUUID(), { command: "void", id: quote.id, note: "重新报价" });
    expect(commercialDocument(sql, quote.id)).toMatchObject({ void_reason: "重新报价", snapshot: { total: "1000000" } });
  }, root));

  it("upgrades existing deliveries and inactive customers without recognizing revenue", () => {
    const old = mkdtempSync(join(tmpdir(), "micro-erp-old-delivery-"));
    try {
      const legacy = openSqlite(join(old, "studio.sqlite"));
      const customer = randomUUID();
      const order = randomUUID();
      try {
        applyMigrations(legacy, availableMigrations().slice(0, 3));
        legacy.prepare(`INSERT INTO contacts (id,name,person,phone,email,region,address,currency,terms,note,archived)
          VALUES (?,'旧客户','','','','','','CNY','','',1)`).run(customer);
        legacy.prepare("INSERT INTO contact_roles VALUES (?,'customer')").run(customer);
        legacy.prepare(`INSERT INTO orders (id,number,customer_id,name,currency,business_date,expected_date,confirmed_date,status,note)
          VALUES (?,'ORD-OLD',?,'旧订单','CNY',?,'',?,'delivered','')`).run(order, customer, date, date);
        legacy.prepare("INSERT INTO order_deliveries VALUES (?,?,?,?)").run(randomUUID(), order, "2026-01-22", "第一批");
        legacy.prepare("INSERT INTO order_deliveries VALUES (?,?,?,?)").run(randomUUID(), order, "2026-02-22", "末批");
      } finally {
        legacy.close();
      }
      migrate(old);
      withDatabase((sql) => {
        expect(sql.prepare("SELECT is_final FROM order_deliveries ORDER BY business_date").all()).toEqual([{ is_final: 0n }, { is_final: 1n }]);
        expect(sql.prepare("SELECT archived FROM contact_roles WHERE contact_id=?").get(customer)).toEqual({ archived: 1n });
        expect(recognitionPeriod(sql, "2026-01-01", "2026-02-28")).toEqual({ revenue: 0n, cost: 0n, profit: 0n });
      }, old);
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });

  it("confirms actual delivery batches into separate months and puts a late cost in the later period", () => withDatabase((sql) => {
    const setup = fixture(sql);
    receipt(sql, setup);
    const cost = runOrderCommand(sql, randomUUID(), { id: setup.id, type: "project_cost", date, kind: "smt", amount: "6000", note: "两批加工费用", accountId: "" });
    const late = runOrderCommand(sql, randomUUID(), { id: setup.id, type: "project_cost", date: "2026-03-03", kind: "logistics", amount: "100", note: "追加费用", accountId: "" });
    runOrderCommand(sql, randomUUID(), { id: setup.id, type: "deliver_order", date: "2026-01-25", note: "第一批", final: false });
    runOrderCommand(sql, randomUUID(), { id: setup.id, type: "deliver_order", date: "2026-02-25", note: "第二批", final: true });
    const [first, last] = orderDetails(sql, setup.id).deliveries;
    const input = { type: "recognize_delivery", orderId: setup.id, date: "", reduceRevenue: false, note: "交付验收", costs: [] };
    const confirm = (deliveryId: string, amount: string, costAmount: string, key = randomUUID()) => runRecognitionCommand(sql, key, {
      ...input, deliveryId, amount, costs: [{ id: cost.id, amount: costAmount, reduce: false }],
    });
    expect(() => confirm(last.id, "4000", "2400")).toThrow(/更早/);
    const key = randomUUID();
    expect(confirm(first.id, "6000", "3600", key)).toEqual(confirm(first.id, "6000", "3600", key));
    expect(() => confirm(first.id, "6000", "3600")).toThrow(/已确认/);
    expect(() => confirm(last.id, "3900", "2400")).toThrow(/最终交付/);
    expect(() => confirm(last.id, "4000", "2400.01")).toThrow(/超过/);
    expect(() => runRecognitionCommand(sql, randomUUID(), { ...input, deliveryId: last.id, amount: "4000", costs: [{ id: late.id, amount: "100", reduce: false }] })).toThrow(/以前发生/);
    confirm(last.id, "4000", "2400");
    expect(recognitionPeriod(sql, "2026-01-01", "2026-01-31")).toEqual({ revenue: 600_000n, cost: 360_000n, profit: 240_000n });
    expect(recognitionPeriod(sql, "2026-02-01", "2026-02-28")).toEqual({ revenue: 400_000n, cost: 240_000n, profit: 160_000n });
    expect(() => runOrderCommand(sql, randomUUID(), { id: setup.id, type: "amend_order", date: "2026-03-03", amount: "9500", cancel: false, note: "后续折让" })).toThrow(/低于已确认收入/);
    runRecognitionCommand(sql, randomUUID(), { ...input, type: "adjust_recognition", deliveryId: last.id,
      date: "2026-03-03", amount: "500", reduceRevenue: true, note: "折让和后到物流费", costs: [{ id: late.id, amount: "100", reduce: false }] });
    runOrderCommand(sql, randomUUID(), { id: setup.id, type: "amend_order", date: "2026-03-03", amount: "9500", cancel: false, note: "后续折让" });
    expect(recognitionPeriod(sql, "2026-02-01", "2026-02-28")).toEqual({ revenue: 400_000n, cost: 240_000n, profit: 160_000n });
    expect(recognitionPeriod(sql, "2026-03-01", "2026-03-31")).toEqual({ revenue: -50_000n, cost: 10_000n, profit: -60_000n });
    const order = orderDetails(sql, setup.id);
    expect(order.recognition).toMatchObject({ revenue: 950_000n, cost: 610_000n, profit: 340_000n });
    expect(grossMargin(order.recognition.profit, order.recognition.revenue)).toBe("35.79%");
    expect(accountBalance(sql, setup.accountId, "2026-03-03")).toBe(500_000n);
  }, root));

  it("posts deposits and final payments once, keeping advances separate from revenue", () => withDatabase((sql) => {
    const setup = fixture(sql);
    expect(receivables(sql, date).map(({ bucket, remaining }) => [bucket, remaining])).toEqual([["today", 500_000n], ["upcoming", 500_000n]]);
    const key = randomUUID();
    expect(receipt(sql, setup, "5000", key)).toEqual(receipt(sql, setup, "5000", key));
    expect(orderDetails(sql, setup.id)).toMatchObject({ received: 500_000n, outstanding: 500_000n, collection: "部分收款", revision: { total_minor: 1_000_000n } });
    expect(dashboard(sql, "2026-01")).toMatchObject({ revenue: 0n, total: 500_000n });
    expect(receivables(sql, "2026-02-21")[0].bucket).toBe("late");
    receipt(sql, setup);
    expect(orderDetails(sql, setup.id)).toMatchObject({ received: 1_000_000n, outstanding: 0n, collection: "已结清" });
    expect(accountBalance(sql, setup.accountId, date)).toBe(1_000_000n);
  }, root));

  it("reopens the original installment, then tracks an amended contract and excess refund without double posting", () => withDatabase((sql) => {
    const setup = fixture(sql);
    const first = receipt(sql, setup);
    const lastPlan = orderDetails(sql, setup.id).plan[1];
    const second = receipt(sql, setup, "5000", randomUUID(), lastPlan.id);
    const refund = (paymentId: string, amount: string) => runOrderCommand(sql, randomUUID(), {
      ...setup, type: "order_refund", paymentId, date, amount, method: "bank", note: "退款测试" });
    refund(first.id, "1000");
    expect(orderDetails(sql, setup.id).plan.map(({ remaining }) => remaining)).toEqual([100_000n, 0n]);
    expect(() => refund(first.id, "4001")).toThrow(/超过/);
    expect(() => runCashCommand(sql, randomUUID(), { type: "reverse", id: second.id, date, note: "错误方式" })).toThrow(/关联项目/);
    runOrderCommand(sql, randomUUID(), { id: setup.id, type: "amend_order", date, amount: "8000", cancel: false, note: "客户折让" });
    expect(orderDetails(sql, setup.id)).toMatchObject({ outstanding: 0n, received: 900_000n, excess: 100_000n });
    refund(second.id, "1000");
    expect(orderDetails(sql, setup.id)).toMatchObject({ outstanding: 0n, received: 800_000n, excess: 0n });
    expect(accountBalance(sql, setup.accountId, date)).toBe(800_000n);
  }, root));

  it("separates incurred project costs, payments and payment corrections", () => withDatabase((sql) => {
    const setup = fixture(sql);
    receipt(sql, setup);
    const cost = runOrderCommand(sql, randomUUID(), { type: "project_cost", id: setup.id, date, kind: "smt", amount: "1500", note: "委外加工", accountId: "" });
    expect(orderDetails(sql, setup.id)).toMatchObject({ occurred: 150_000n, paid: 0n, projectCash: 500_000n });
    const payment = runOrderCommand(sql, randomUUID(), { ...setup, type: "project_cost_pay", costId: cost.id, date, amount: "1000", note: "" });
    expect(orderDetails(sql, setup.id)).toMatchObject({ occurred: 150_000n, paid: 100_000n, projectCash: 400_000n });
    expect(() => runOrderCommand(sql, randomUUID(), { ...setup, type: "project_cost_pay", costId: cost.id, date, amount: "501", note: "" })).toThrow(/待付/);
    runOrderCommand(sql, randomUUID(), { id: setup.id, type: "project_cost_reverse", paymentId: payment.id, date, note: "错误账单录入" });
    expect(orderDetails(sql, setup.id)).toMatchObject({ occurred: 150_000n, paid: 0n, projectCash: 500_000n });
  }, root));

  it("issues a unique immutable receipt, reuses it and replaces a voided receipt without posting cash", () => withDatabase((sql) => {
    const setup = fixture(sql);
    const first = receipt(sql, setup);
    runReceiptCommand(sql, randomUUID(), { type: "studio_profile", name: "工作室", contact: "", logo: null, stamp: null, removeLogo: false, removeStamp: false });
    const draft = receiptDraft(sql, first.id);
    const issue = { type: "issue_receipt", id: first.id, stamp: draft.stamp, language: "both", showTotals: true, showStamp: false };
    const signed = runReceiptCommand(sql, randomUUID(), issue);
    expect(signed.label).toMatch(/^REC-\d{8}-\d{3}$/);
    expect(runReceiptCommand(sql, randomUUID(), issue).id).toBe(signed.id);
    expect(accountBalance(sql, setup.accountId, date)).toBe(500_000n);
    receipt(sql, setup);
    expect(getReceipt(sql, signed.id)?.snapshot).toMatchObject({ collected: "500000", outstanding: "500000", amount: "500000" });
    runReceiptCommand(sql, randomUUID(), { type: "void_receipt", id: signed.id, note: "重开凭证" });
    expect(() => runReceiptCommand(sql, randomUUID(), issue)).toThrow(/预览后/);
    const reissued = runReceiptCommand(sql, randomUUID(), { ...issue, stamp: receiptDraft(sql, first.id).stamp });
    expect(reissued.label).not.toBe(signed.label);
    expect(getReceipt(sql, reissued.id)).toMatchObject({ supersedes_id: signed.id, snapshot: { collected: "1000000", outstanding: "0" } });
    expect(accountBalance(sql, setup.accountId, date)).toBe(1_000_000n);
  }, root));

  it("restores a stage-one backup through isolated migrations while preserving funds", () => {
    const password = "test-password-with-length";
    const path = join(root, "phase-one.sqlite");
    const legacy = openSqlite(path);
    try {
      applyMigrations(legacy, availableMigrations().slice(0, 1));
      setPassword(legacy, password);
      runCashCommand(legacy, randomUUID(), { type: "create_account", name: "旧账账户", amount: "123.45", accountType: "bank", note: "", date });
    } finally {
      legacy.close();
    }
    withDatabase((sql) => setPassword(sql, password), root);
    const bytes = readFileSync(path);
    const payload = JSON.stringify({ format: "micro-erp.backup.v1", createdAt: new Date().toISOString(), attachments: [],
      database: { name: "studio.sqlite", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }, content: bytes.toString("base64") });
    restoreBackup(payload, password, root);
    expect(withDatabase((sql) => dashboard(sql).total, root)).toBe(12_345n);
    expect(withDatabase((sql) => receivables(sql), root)).toEqual([]);
  });
});
