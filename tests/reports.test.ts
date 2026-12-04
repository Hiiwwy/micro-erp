import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { analysisPeriod } from "../src/domain/analysis-period";
import { migrate, withDatabase, type Sqlite } from "../src/db/database";
import { runCashCommand } from "../src/modules/funds";
import { runOrderCommand } from "../src/modules/orders";
import { overviewPeriod } from "../src/modules/overview";
import { readReport, reportCsv, reportFilters } from "../src/modules/reports";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "micro-erp-reports-"));
  migrate(root);
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

const date = "2026-01-20";

function bank(sql: Sqlite, name: string, amount = "10000") {
  return runCashCommand(sql, randomUUID(), { type: "create_account", name, amount, accountType: "bank", date, note: "" }).id;
}

it("reconciles scoped cash entries, snapshot balances and period totals", () => withDatabase((sql) => {
  const source = bank(sql, "=源账户");
  const target = bank(sql, "收款账户", "0");
  runCashCommand(sql, randomUUID(), { type: "post_cash", kind: "transfer", accountId: source, targetId: target, amount: "2000", fee: "10", date, categoryId: "", note: "" });
  runCashCommand(sql, randomUUID(), { type: "post_cash", kind: "expense", accountId: source, targetId: "", amount: "100", fee: "", date: "2026-02-01", categoryId: "daily", note: "" });

  const period = { start: "2026-01-01", end: "2026-01-31" };
  const balances = readReport(sql, reportFilters({ ...period, type: "balances", account: source }));
  expect(balances.rows).toEqual([["=源账户", "CNY", date, "7990.00", "7990.00", "1", "2026-01-31"]]);
  const list = readReport(sql, reportFilters({ ...period, type: "entries", account: source }));
  expect(list.rows.map((line) => line[6])).toEqual(["-2000.00", "-10.00", "10000.00"]);
  const scoped = readReport(sql, reportFilters({ type: "entries", start: date, end: "2026-02-01", currency: "CNY", category: "daily" }));
  expect(scoped.rows.map((line) => [line[0], line[5], line[6]])).toEqual([["2026-02-01", "CNY", "-100.00"]]);
  expect(reportCsv(list)).toContain(`"'=源账户"`);
  expect(readReport(sql, reportFilters({ ...period, type: "cash" })).rows[0]).toEqual(["2026-01", "0.00", "10.00", "-10.00", "0.00", "0.00"]);
}, root));

it("uses cutoff dates for payment allocations and contract totals without recognizing revenue from a receipt", () => withDatabase((sql) => {
  const accountId = bank(sql, "银行卡");
  const customer = runOrderCommand(sql, randomUUID(), { type: "new_customer", name: "报表客户", person: "", phone: "", email: "", region: "", address: "", currency: "CNY", terms: "", note: "" }).id;
  const id = runOrderCommand(sql, randomUUID(), { type: "create_order", customerId: customer, name: "合同项目", date, expected: "", note: "",
    confirm: true, items: [{ description: "元器件", quantity: "1", unit: "600" }], plans: [] }).id;
  const pay = runOrderCommand(sql, randomUUID(), { type: "order_receipt", accountId, id, date: "2026-02-01", amount: "300", method: "bank", scheduleId: "", note: "" });
  runOrderCommand(sql, randomUUID(), { type: "order_refund", accountId, id, date: "2026-03-01", paymentId: pay.id, amount: "100", method: "bank", note: "退款测试" });
  const arAt = (end: string) => readReport(sql, reportFilters({ end, type: "receivables", customer })).rows[0].at(-1);
  expect(arAt("2026-01-31")).toBe("600.00");
  expect(arAt("2026-02-28")).toBe("300.00");
  expect(arAt("2026-03-01")).toBe("400.00");
  expect(readReport(sql, reportFilters({ type: "income", start: date, end: "2026-03-31" })).rows.at(-1)?.at(-1)).toBe("0.00");
  const position = readReport(sql, reportFilters({ end: "2026-02-28", type: "position" }));
  expect(position.rows.find((row) => row[1] === "客户未履约预收款")?.[2]).toBe("300.00");
  expect(position.rows.find((row) => row[1] === "未结履约款项")?.[2]).toBe("0.00");
  const period = analysisPeriod({ range: "quarter", year: "2026", quarter: "1" }, "2026-12-02");
  expect([period.start, period.end]).toEqual(["2026-01-01", "2026-03-31"]);
  expect(overviewPeriod(sql, period.start, period.end)).toMatchObject({ contracts: { total: 60_000n }, receivable: 40_000n, revenue: 0n, profit: 0n, cash: { net: 20_000n } });
}, root));
