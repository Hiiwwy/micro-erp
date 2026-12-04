import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrate, withDatabase, type Sqlite } from "../src/db/database";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { accountOverview, cashPeriod, flowLabel, listFlows } from "../src/modules/queries";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "micro-erp-currencies-"));
  migrate(root);
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

const date = "2026-01-20";
const later = "2026-03-10";
const submit = (sql: Sqlite, input: Record<string, unknown>) => runCashCommand(sql, randomUUID(), { date, note: "", ...input });
const rate = (sql: Sqlite, currency: string, value: string, effective = date) => submit(sql, { type: "save_rate", currency, rate: value, date: effective });
const open = (sql: Sqlite, currency: string, amount = "0", fixedRate?: string) => submit(sql, {
  type: "create_account", name: currency + " 账户", currency, accountType: "bank", amount, rate: fixedRate,
}).id;

it("posts gross and fee separately and preserves USD snapshots when reference and valuation rates change", () => withDatabase((sql) => {
  const accountId = open(sql, "USD");
  const raw = { type: "post_cash", kind: "other_in", accountId, targetId: "", categoryId: "", amount: "500", fee: "10" };
  expect(() => submit(sql, raw)).toThrow(/先登记 USD/);
  rate(sql, "USD", "7.2");
  const posted = submit(sql, raw);
  rate(sql, "USD", "7.5");
  expect(accountBalance(sql, accountId, later)).toBe(49_000n);
  const current = accountOverview(sql, later).find((row) => row.id === accountId)!;
  expect(current).toMatchObject({ estimatedCny: 367_500n, valuation: { rate: "7.5" } });
  expect(cashPeriod(sql, date, date)).toMatchObject({ incoming: 360_000n, outgoing: 7200n, net: 352_800n, revenue: 0n, cost: 7200n });
  const flow = listFlows(sql, { direction: "in", accountId }).rows[0];
  expect(flow.id).toBe(posted.id);
  expect(flow.lines).toMatchObject([{ rate: "7.2", base_amount_minor: 360_000n }, { rate: "7.2", base_amount_minor: -7200n }]);
  submit(sql, { type: "reverse", id: posted.id, date: later, note: "更正原收款" });
  expect(accountBalance(sql, accountId, later)).toBe(0n);
  expect(cashPeriod(sql, date, later)).toMatchObject({ net: 0n, cost: 0n });
}, root));

it("posts cross-currency principal and source fee atomically with JPY whole-unit precision", () => withDatabase((sql) => {
  const source = open(sql, "CNY", "1000");
  const target = open(sql, "JPY");
  rate(sql, "JPY", "0.048");
  const raw = { type: "post_cash", kind: "transfer", accountId: source, targetId: target, categoryId: "", amount: "480", fee: "5" };
  expect(() => submit(sql, raw)).toThrow(/实际转入本金/);
  expect(() => submit(sql, { ...raw, targetAmount: "10000.1" })).toThrow(/整数金额/);
  expect(accountBalance(sql, source, date)).toBe(100_000n);
  submit(sql, { ...raw, targetAmount: "10000" });
  expect(accountBalance(sql, source, date)).toBe(51_500n);
  expect(accountBalance(sql, target, date)).toBe(10_000n);
  const exchange = listFlows(sql, { direction: "internal" }).rows[0];
  expect(flowLabel(exchange)).toBe("货币兑换");
  expect(exchange.lines.map((line) => [line.currency, line.amount_minor, line.base_amount_minor])).toEqual([
    ["CNY", -48_000n, -48_000n], ["JPY", 10_000n, 48_000n], ["CNY", -500n, -500n],
  ]);
  expect(cashPeriod(sql, date, date)).toMatchObject({ incoming: 0n, outgoing: 500n, cost: 500n, revenue: 0n });
}, root));

it("keeps missing balance estimates visible when an account used a one-off opening rate", () => withDatabase((sql) => {
  const accountId = open(sql, "HKD", "10", "0.9");
  expect(accountOverview(sql, later).find((row) => row.id === accountId)).toMatchObject({ balance: 1000n, estimatedCny: null, valuation: null });
  expect(listFlows(sql, { accountId }).rows[0].lines[0]).toMatchObject({ rate: "0.9", base_amount_minor: 900n });
}, root));
