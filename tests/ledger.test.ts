import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, withDatabase, type Sqlite } from "../src/db/database";
import { login, logout, setPassword, validSession } from "../src/modules/auth";
import { exportBackup, restoreBackup } from "../src/modules/backup";
import { accountBalance, runCashCommand } from "../src/modules/funds";
import { formatAmount } from "../src/domain/number-display";
import { accountOverview, dashboard, listFlows } from "../src/modules/queries";

const date = "2026-01-20";
const password = "isolated-test-credential";
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "micro-erp-test-"));
  migrate(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function account(sql: Sqlite, name: string, amount = "0", openingDate = date) {
  return runCashCommand(sql, randomUUID(), { type: "create_account", name, amount, accountType: "bank", note: "", date: openingDate }).id;
}

function transfer(source: string, target: string, amount: string, fee = "") {
  return { type: "post_cash", kind: "transfer", accountId: source, targetId: target, amount, fee, note: "", date, categoryId: "" };
}

describe("phase-one ledger", () => {
  it("moves exactly 2,000 CNY internally and applies an identical request only once", () => withDatabase((sql) => {
    const bank = account(sql, "银行卡", "6000");
    const wallet = account(sql, "支付宝", "1000");
    const key = randomUUID();
    const request = transfer(bank, wallet, "2000");
    expect(runCashCommand(sql, key, request)).toEqual(runCashCommand(sql, key, request));
    expect(() => runCashCommand(sql, key, { ...request, amount: "3000" })).toThrow(/提交标识/);
    expect(accountBalance(sql, bank, date)).toBe(400_000n);
    expect(accountBalance(sql, wallet, date)).toBe(300_000n);
    expect(dashboard(sql, "2026-01")).toMatchObject({ total: 700_000n, net: 0n, incoming: 0n, outgoing: 0n, revenue: 0n, cost: 0n });
  }, root));

  it("filters account movements before pagination and keeps transfer fees in the net debit", () => withDatabase((sql) => {
    const bank = account(sql, "银行卡", "8000");
    const wallet = account(sql, "支付宝");
    const deposit = runCashCommand(sql, randomUUID(), { ...transfer(bank, "", "5000"), kind: "other_in" });
    const expense = runCashCommand(sql, randomUUID(), { ...transfer(bank, "", "200"), kind: "expense", categoryId: "daily" });
    const moved = runCashCommand(sql, randomUUID(), transfer(bank, wallet, "2000", "10"));
    expect(listFlows(sql, { direction: "in", pageSize: 1 }).rows[0].id).toBe(deposit.id);
    const outgoing = listFlows(sql, { direction: "out", accountId: bank });
    expect(outgoing.rows.map((row) => row.id)).toEqual([expense.id]);
    expect(formatAmount(outgoing.rows[0].changes[0].amount_minor, "CNY", 2, true)).toBe("−¥200.00");
    const internal = listFlows(sql, { direction: "internal" }).rows[0];
    expect(internal.id).toBe(moved.id);
    expect(internal.changes.map((entry) => entry.amount_minor)).toEqual([-201_000n, 200_000n]);
    expect(internal.lines.map((entry) => entry.amount_minor)).toEqual([-200_000n, 200_000n, -1000n]);
    expect(listFlows(sql, { direction: "internal", accountId: wallet }).rows[0].changes).toMatchObject([{ account_id: wallet, amount_minor: 200_000n }]);
  }, root));

  it("rejects a backdated debit that would overdraw and rolls back both transfer legs", () => withDatabase((sql) => {
    const bank = account(sql, "银行卡", "1", "2026-01-01");
    const wallet = account(sql, "支付宝", "0", "2026-01-01");
    runCashCommand(sql, randomUUID(), { type: "post_cash", kind: "owner_in", accountId: bank, targetId: "", amount: "500", fee: "", note: "", date: "2026-01-24", categoryId: "" });
    expect(() => runCashCommand(sql, randomUUID(), transfer(bank, wallet, "500"))).toThrow(/负余额/);
    expect(accountBalance(sql, bank, "2026-01-25")).toBe(50_100n);
    expect(accountBalance(sql, wallet, "2026-01-25")).toBe(0n);
    expect(dashboard(sql, "2026-01")).toMatchObject({ owner: 50_000n, revenue: 0n, cost: 0n });
  }, root));

  it("records fees once, reverses original lines, and separates reconciliation deltas", () => withDatabase((sql) => {
    const bank = account(sql, "银行卡", "1000");
    const wallet = account(sql, "支付宝");
    const posted = runCashCommand(sql, randomUUID(), transfer(bank, wallet, "500", "10"));
    expect(dashboard(sql, "2026-01")).toMatchObject({ total: 99_000n, net: -1000n, cost: 1000n });
    runCashCommand(sql, randomUUID(), { type: "reverse", id: posted.id, date, note: "原始录入错误" });
    expect(() => runCashCommand(sql, randomUUID(), { type: "reverse", id: posted.id, date, note: "再次冲销" })).toThrow(/已冲销/);
    runCashCommand(sql, randomUUID(), { type: "reconcile", accountId: bank, date, amount: "998", note: "对账差异两元", adjust: true });
    expect(dashboard(sql, "2026-01")).toMatchObject({ total: 99_800n, net: 0n, cost: 0n, adjusted: -200n });
  }, root));

  it("round-trips the signed 64-bit monetary upper bound through SQLite and Drizzle", () => withDatabase((sql) => {
    const id = account(sql, "边界账户", "92233720368547758.07");
    expect(accountOverview(sql)[0]).toMatchObject({ id, opening: 9_223_372_036_854_775_807n, balance: 9_223_372_036_854_775_807n });
  }, root));

  it("limits login attempts and invalidates persisted sessions on logout", () => withDatabase((sql) => {
    setPassword(sql, password);
    const token = login(sql, password, 1000);
    expect(validSession(sql, token, 1001)).toBe(true);
    logout(sql, token);
    expect(validSession(sql, token, 1001)).toBe(false);
    for (let count = 0; count < 8; count++) expect(() => login(sql, "incorrect-password", 1000)).toThrow(/密码错误/);
    expect(() => login(sql, password, 1001)).toThrow(/尝试过多/);
    expect(login(sql, password, 2000)).toBeTruthy();
  }, root));

  it("rejects a damaged backup, saves a pre-restore snapshot and clears restored sessions", () => {
    const session = withDatabase((sql) => {
      setPassword(sql, password);
      account(sql, "原有账户", "100");
      return login(sql, password);
    }, root);
    const saved = exportBackup(root);
    withDatabase((sql) => account(sql, "随后新增", "200"), root);
    const damaged = JSON.parse(saved);
    damaged.database.sha256 = "a".repeat(64);
    expect(() => restoreBackup(JSON.stringify(damaged), password, root)).toThrow(/校验失败/);
    expect(withDatabase((sql) => dashboard(sql).total, root)).toBe(30_000n);
    restoreBackup(saved, password, root);
    expect(withDatabase((sql) => dashboard(sql).total, root)).toBe(10_000n);
    expect(withDatabase((sql) => validSession(sql, session), root)).toBe(false);
    expect(readdirSync(join(root, "backups"))).toHaveLength(1);
  });
});
