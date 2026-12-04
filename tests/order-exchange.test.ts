import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrate, withDatabase, type Sqlite } from "../src/db/database";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { holdingReport } from "../src/modules/fx-holdings";
import { orderSettlementGain, settlementPeriod } from "../src/modules/order-exchange";
import { orderDetails, runOrderCommand } from "../src/modules/orders";
import { cashPeriod, listFlows } from "../src/modules/queries";
import { receiptDraft } from "../src/modules/receipts";
import { recognitionPeriod, runRecognitionCommand } from "../src/modules/recognition";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "micro-erp-order-fx-"));
  migrate(root);
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

const january = "2026-01-02";
const submit = (sql: Sqlite, input: Record<string, unknown>) => runCashCommand(sql, randomUUID(), { date: january, note: "", ...input });
const orderCommand = (sql: Sqlite, input: Record<string, unknown>, key = randomUUID()) => runOrderCommand(sql, key, { date: january, note: "", ...input });

function open(sql: Sqlite, currency: string) {
  return submit(sql, { type: "create_account", name: currency + " 银行", accountType: "bank", amount: "0", currency }).id;
}

function create(sql: Sqlite, currency: string, amount: string) {
  const customerId = orderCommand(sql, { type: "new_customer", name: "海外客户", person: "", phone: "", email: "", region: "", address: "", currency: "USD", terms: "" }).id;
  return orderCommand(sql, { type: "create_order", customerId, currency, name: "PCBA 项目", expected: "", confirm: true,
    items: [{ description: "控制板", quantity: "1", unit: amount }], plans: [] }).id;
}

it("settles USD prepayment by delivery period and keeps customer fees, holding gain and refunds independent", () => withDatabase((sql) => {
  const usd = open(sql, "USD");
  const bank = open(sql, "CNY");
  const id = create(sql, "USD", "1000");
  const receipt = { type: "order_receipt", id, accountId: usd, date: "2026-01-10", amount: "500", fee: "10", rate: "7.2", method: "bank", scheduleId: "" };
  const key = randomUUID();
  const paid = orderCommand(sql, receipt, key);
  expect(orderCommand(sql, receipt, key)).toEqual(paid);
  expect(orderDetails(sql, id)).toMatchObject({ currency: "USD", received: 50_000n, outstanding: 50_000n, projectCash: 352_800n });
  expect(accountBalance(sql, usd, "2026-01-10")).toBe(49_000n);
  expect(listFlows(sql, { accountId: usd, direction: "in" }).rows[0]).toMatchObject({ linked_kind: "客户收款", changes: [{ currency: "USD", amount_minor: 49_000n }] });
  expect(receiptDraft(sql, paid.id).data).toMatchObject({ currency: "USD", amount: "50000", orderCurrency: "USD", outstanding: "50000" });
  expect(orderSettlementGain(sql, id, "2026-01-10")).toBe(0n);
  expect(cashPeriod(sql, january, "2026-01-10")).toMatchObject({ cost: 7200n, net: 352_800n, revenue: 0n });

  function confirm(date: string, amount: string, rate: string, final: boolean) {
    orderCommand(sql, { id, type: "deliver_order", date, note: "确认交付", final });
    const deliveryId = orderDetails(sql, id).deliveries.at(-1)!.id;
    runRecognitionCommand(sql, randomUUID(), { type: "recognize_delivery", orderId: id, deliveryId, date, amount, rate,
      reduceRevenue: false, note: "客户验收", costs: [] });
  }
  confirm("2026-01-20", "400", "7.1", false);
  confirm("2026-02-02", "600", "7.3", true);
  submit(sql, { type: "save_rate", currency: "USD", date: "2026-01-20", rate: "8" });
  expect(recognitionPeriod(sql, "2026-01-01", "2026-01-31").revenue).toBe(284_000n);
  expect(recognitionPeriod(sql, "2026-02-01", "2026-02-28").revenue).toBe(438_000n);
  expect(settlementPeriod(sql, "2026-01-01", "2026-01-31")[0].amount).toBe(4000n);
  expect(settlementPeriod(sql, "2026-02-01", "2026-02-28")[0].amount).toBe(-1000n);

  submit(sql, { type: "post_cash", kind: "transfer", date: "2026-02-20", accountId: usd, targetId: bank, amount: "100", targetAmount: "760", rate: "7.2", fee: "1", categoryId: "" });
  expect(holdingReport(sql, "2026-02-01", "2026-02-28")).toMatchObject([{ account: usd, quantity: 38_900n, cost: 280_080n, realized: 4000n }]);

  orderCommand(sql, { type: "order_refund", id, accountId: usd, paymentId: paid.id, date: "2026-03-05", amount: "100", rate: "7.4", method: "bank", note: "退回部分货款" });
  expect(orderDetails(sql, id).outstanding).toBe(60_000n);
  expect(settlementPeriod(sql, "2026-03-01", "2026-03-31")[0].amount).toBe(-1000n);
  expect(holdingReport(sql, "2026-03-01", "2026-03-31")[0].realized).toBe(2000n);
  expect(() => submit(sql, { type: "post_cash", kind: "other_out", accountId: usd, targetId: "", date: "2026-02-10",
    amount: "1", rate: "7.2", fee: "", categoryId: "" })).toThrow(/最新流水/);
}, root));

it("preserves three currencies when the payment platform deposits in a currency different from the contract and customer", () => withDatabase((sql) => {
  const id = create(sql, "CNY", "100");
  const eur = open(sql, "EUR");
  const input = { type: "order_receipt", id, accountId: eur, amount: "100", paidCurrency: "USD", paidAmount: "14", rate: "7.8", method: "bank", scheduleId: "" };
  expect(() => orderCommand(sql, input)).toThrow(/实际毛额/);
  const posted = orderCommand(sql, { ...input, accountAmount: "13", fee: "1" });
  expect(orderDetails(sql, id)).toMatchObject({ received: 10_000n, outstanding: 0n, projectCash: 9360n,
    payments: [{ amount: 10_000n, originalAmount: 1400n, originalCurrency: "USD", accountAmount: 1300n, accountCurrency: "EUR", fee: 100n }] });
  expect(receiptDraft(sql, posted.id).data).toMatchObject({ amount: "1400", currency: "USD", orderCurrency: "CNY" });
}, root));
