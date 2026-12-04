import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { applyMigrations, availableMigrations, openSqlite, type Sqlite } from "../src/db/database";
import { commercialMarkup, type DocumentType } from "../src/domain/commercial";
import { commercialDocument, commercialDraft, runCommercialCommand } from "../src/modules/commercial";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { orderDetails, runOrderCommand } from "../src/modules/orders";
import { runReceiptCommand } from "../src/modules/receipts";

const date = "2026-01-20";

function studio(sql: Sqlite, name: string) {
  runReceiptCommand(sql, randomUUID(), { type: "studio_profile", name, contact: "", logo: null, stamp: null, removeLogo: false, removeStamp: false });
}

function issue(sql: Sqlite, type: DocumentType, sourceId: string) {
  return { command: "issue", type, sourceId, digest: commercialDraft(sql, sourceId, type).digest };
}

it("issues exactly one voucher per original payment, snapshots actual debit, and flags an eventual reversal", () => {
  const sql = openSqlite(":memory:");
  try {
    applyMigrations(sql);
    studio(sql, "工作室甲");
    const accountId = runCashCommand(sql, randomUUID(), { type: "create_account", name: "美元账户", accountType: "bank",
      currency: "USD", rate: "7.20", amount: "100", note: "", date }).id;
    const payment = runCashCommand(sql, randomUUID(), { type: "post_cash", kind: "expense", accountId, targetId: "",
      categoryId: "processing", amount: "50", fee: "2.5", rate: "7.20", note: "<测试费用>", date });
    const command = issue(sql, "payment_voucher", payment.id);
    const key = randomUUID();
    const first = runCommercialCommand(sql, key, command);
    expect(runCommercialCommand(sql, key, command)).toEqual(first);
    expect(runCommercialCommand(sql, randomUUID(), command)).toEqual(first);
    expect(first.label).toMatch(/^PAY-/);
    const signed = commercialDocument(sql, first.id)!;
    expect(signed).toMatchObject({ transaction_id: payment.id, template_version: 1n,
      snapshot: { studio: "工作室甲", total: "5000", fee: "250", currency: "USD" } });
    const html = commercialMarkup(signed.snapshot, signed.type, signed.number, signed.issued_date);
    expect(html).toContain("52.50 USD");
    expect(html).toContain("&lt;测试费用&gt;");
    expect(accountBalance(sql, accountId, date)).toBe(4750n);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM transactions").get()).toEqual({ count: 2n });
    const opening = sql.prepare<[], { id: string }>("SELECT id FROM transactions WHERE kind='opening'").get()!;
    expect(() => commercialDraft(sql, opening.id, "payment_voucher")).toThrow(/外部付款/);

    runCommercialCommand(sql, randomUUID(), { command: "void", id: first.id, note: "更新抬头" });
    studio(sql, "工作室乙");
    expect(() => runCommercialCommand(sql, randomUUID(), command)).toThrow(/刷新预览/);
    const reissued = runCommercialCommand(sql, randomUUID(), issue(sql, "payment_voucher", payment.id));
    expect(reissued.id).not.toBe(first.id);
    expect(commercialDocument(sql, first.id)?.snapshot.studio).toBe("工作室甲");

    runCashCommand(sql, randomUUID(), { type: "reverse", id: payment.id, date, note: "付款录入更正" });
    const reversed = commercialDocument(sql, reissued.id)!;
    expect(reversed.reversed).toBe(true);
    expect(commercialMarkup(reversed.snapshot, reversed.type, reversed.number, reversed.issued_date, undefined, false, reversed.reversed)).toContain("原付款已冲销");
    expect(() => runCommercialCommand(sql, randomUUID(), issue(sql, "payment_voucher", payment.id))).toThrow(/已经冲销/);
    expect(accountBalance(sql, accountId, date)).toBe(10000n);
  } finally {
    sql.close();
  }
});

it("migrates legacy quotations and signs a delivery note solely from its recorded batch", () => {
  const sql = openSqlite(":memory:");
  try {
    const migrations = availableMigrations();
    applyMigrations(sql, migrations.slice(0, 9));
    studio(sql, "旧工作室");
    const customerId = runOrderCommand(sql, randomUUID(), { type: "new_customer", name: "客户甲", person: "", phone: "", email: "",
      region: "", address: "", currency: "CNY", terms: "", note: "" }).id;
    const orderId = runOrderCommand(sql, randomUUID(), { type: "create_order", customerId, name: "音频板", date, expected: "", note: "", confirm: true,
      items: [{ description: "整单 100 块", quantity: "100", unit: "10" }], plans: [] }).id;
    const order = orderDetails(sql, orderId);
    const quoteId = randomUUID();
    const legacy = JSON.stringify({ studio: "旧工作室", contact: "", logoId: null, customer: "客户甲", project: "音频板",
      order: order.number, orderDate: date, currency: "CNY", digits: 2, total: "100000", items: [], plans: [] });
    sql.prepare("INSERT INTO commercial_documents VALUES (?,?,?,?,?,?,?, ?,NULL,NULL,NULL)")
      .run(quoteId, "QUO-20260120-001", "quotation", orderId, order.revision.id, date, 1, legacy);
    applyMigrations(sql, migrations.slice(0, 10));
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(commercialDocument(sql, quoteId)).toMatchObject({ id: quoteId, order_id: orderId, revision_id: order.revision.id, data: legacy });

    const deliveryDate = "2026-01-21";
    runOrderCommand(sql, randomUUID(), { type: "deliver_order", id: orderId, date: deliveryDate, note: "第一批交付 20 块，客户自提", final: false });
    const batch = orderDetails(sql, orderId).deliveries[0];
    const oldDeliveryId = randomUUID();
    const oldDelivery = JSON.stringify({ studio: "旧工作室", contact: "", logoId: null, party: "客户甲",
      reference: order.number, project: "音频板", deliveryDate, detail: batch.detail, final: false });
    sql.prepare(`INSERT INTO commercial_documents
      (id,number,type,order_id,delivery_id,issued_date,template_version,data,voided_at,void_reason)
      VALUES (?,'DEL-20260121-001','delivery_note',?,?,?,1,?,?,'旧件作废')`)
      .run(oldDeliveryId, orderId, batch.id, deliveryDate, oldDelivery, deliveryDate);
    applyMigrations(sql);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(commercialDocument(sql, oldDeliveryId)).toMatchObject({ delivery_id: batch.id, data: oldDelivery, void_reason: "旧件作废" });
    expect(commercialDraft(sql, orderId, "quotation").active?.id).toBe(quoteId);

    const command = issue(sql, "delivery_note", batch.id);
    const delivery = runCommercialCommand(sql, randomUUID(), command);
    expect(runCommercialCommand(sql, randomUUID(), command)).toEqual(delivery);
    expect(delivery.label).toMatch(/^DEL-/);
    const signed = commercialDocument(sql, delivery.id)!;
    const html = commercialMarkup(signed.snapshot, signed.type, signed.number, signed.issued_date);
    expect(html).toContain("第一批交付 20 块，客户自提");
    expect(html).not.toContain("整单 100 块");
    expect(sql.prepare("SELECT COUNT(*) AS count FROM recognition_events").get()).toEqual({ count: 0n });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM transactions").get()).toEqual({ count: 0n });
  } finally {
    sql.close();
  }
});


it("reconciles customer contracts and settlements by cutoff and currency without changing a signed statement", () => {
  const sql = openSqlite(":memory:");
  try {
    applyMigrations(sql);
    studio(sql, "对账工作室");
    const submit = (input: Record<string, unknown>) => runOrderCommand(sql, randomUUID(), { date, note: "", ...input });
    const addCustomer = (name: string) => submit({ type: "new_customer", name, person: "", phone: "", email: "",
      region: "", address: "", currency: "CNY", terms: "" }).id;
    const customer = addCustomer("对账客户");
    const other = addCustomer("其他客户");
    const makeOrder = (customerId: string, currency: string, name: string, unit: string, confirm = true) => submit({
      type: "create_order", customerId, currency, name, expected: "", confirm, items: [{ description: name, quantity: "1", unit }], plans: [],
    });
    const order = makeOrder(customer, "CNY", "人民币订单", "100");
    makeOrder(customer, "USD", "美元订单", "50");
    makeOrder(customer, "CNY", "草稿订单", "700", false);
    makeOrder(other, "CNY", "其他客户订单", "800");
    const accountId = runCashCommand(sql, randomUUID(), { type: "create_account", name: "欧元账户", accountType: "bank",
      currency: "EUR", amount: "0", note: "", date }).id;
    const receipt = submit({ type: "order_receipt", id: order.id, date: "2026-01-21", accountId, amount: "120", accountAmount: "13",
      paidCurrency: "USD", paidAmount: "15", rate: "7.8", fee: "1", method: "bank", scheduleId: "" });
    submit({ type: "order_refund", id: order.id, date: "2026-01-22", accountId, paymentId: receipt.id, amount: "30",
      accountAmount: "4", rate: "7.8", method: "bank", note: "部分退款" });

    const beforeRefund = commercialDraft(sql, customer, "customer_statement", "2026-01-21");
    expect(beforeRefund.data).toMatchObject({ totals: [{ currency: "CNY", contract: "10000", received: "12000", outstanding: "0", excess: "2000" }, { currency: "USD" }] });
    const cutoff = "2026-01-24";
    const preview = commercialDraft(sql, customer, "customer_statement", cutoff);
    expect(preview.data).toMatchObject({
      asOf: cutoff, party: "对账客户",
      totals: [
        { currency: "CNY", contract: "10000", received: "9000", outstanding: "1000", excess: "0" },
        { currency: "USD", contract: "5000", received: "0", outstanding: "5000", excess: "0" },
      ],
      orders: [{ project: "人民币订单" }, { project: "美元订单" }],
      movements: [
        { amount: "12000", currency: "CNY", originalAmount: "1500", originalCurrency: "USD", refundOf: null },
        { amount: "3000", currency: "CNY", originalAmount: "400", originalCurrency: "EUR", refundOf: receipt.label },
      ],
    });
    const input = { command: "issue", sourceId: customer, type: "customer_statement", statementDate: cutoff, digest: preview.digest };
    const ledger = sql.prepare("SELECT COUNT(*) AS count FROM transactions").get();
    const statement = runCommercialCommand(sql, randomUUID(), input);
    expect(statement.label).toMatch(/^STA-/);
    expect(runCommercialCommand(sql, randomUUID(), input)).toEqual(statement);
    const document = commercialDocument(sql, statement.id)!;
    expect(document).toMatchObject({ customer_id: customer, statement_date: cutoff, snapshot: preview.data });
    const html = commercialMarkup(document.snapshot, document.type, document.number, document.issued_date);
    expect(html).toContain("+15.00 USD");
    expect(html).toContain("−4.00 EUR");
    expect(html).not.toMatch(/其他客户订单|草稿订单/);

    submit({ type: "amend_order", id: order.id, date: "2026-02-02", amount: "90", note: "后续折让", cancel: false });
    expect(commercialDraft(sql, customer, "customer_statement", cutoff).digest).toBe(preview.digest);
    const next = commercialDraft(sql, customer, "customer_statement", "2026-02-03");
    expect(next.data).toMatchObject({ totals: [{ currency: "CNY", contract: "9000", outstanding: "0" }, { currency: "USD" }] });
    expect(commercialDocument(sql, statement.id)?.snapshot).toEqual(preview.data);
    const voided = runCommercialCommand(sql, randomUUID(), { command: "void", id: statement.id, note: "重新开具" });
    expect(voided.href).toContain(`date=${cutoff}`);
    expect(runCommercialCommand(sql, randomUUID(), input).id).not.toBe(statement.id);
    expect(sql.prepare("SELECT COUNT(*) AS count FROM transactions").get()).toEqual(ledger);
  } finally {
    sql.close();
  }
});
