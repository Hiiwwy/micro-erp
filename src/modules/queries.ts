import { and, eq } from "drizzle-orm";
import { orm, type Sqlite } from "../db/database";
import { entries } from "../db/schema";
import { transactionKinds, type TransactionKind } from "../domain/funds";
import { cnyEquivalent } from "../domain/currency";
import { today } from "../domain/money";
import { currencies, rateAsOf } from "./currencies";
import { accountBalance, listAccounts } from "./funds";

type Flow = {
  id: string; number: string; business_date: string; kind: TransactionKind; internal: bigint;
  note: string; category: string | null; original_number: string | null; was_reversed: bigint;
  order_id: string | null; purchase_id: string | null; linked_kind: string | null;
};
type Line = { name: string; account_id: string; economic_kind: string; amount_minor: bigint; currency: string; rate: string; digits: bigint; base_amount_minor: bigint };

export function accountOverview(sql: Sqlite, date = today()) {
  const codes = new Map(currencies(sql).map((row) => [row.code, row.digits]));
  return listAccounts(sql).filter((row) => row.openingDate <= date).map((selected) => {
    const balance = accountBalance(sql, selected.id, date);
    const digits = codes.get(selected.currency)!;
    const valuation = rateAsOf(sql, selected.currency, date);
    return {
      ...selected, digits, balance, valuation,
      estimatedCny: balance === 0n ? 0n : valuation ? cnyEquivalent(balance, digits, valuation.rate) : null,
      opening: orm(sql).select({ amount: entries.amount }).from(entries).where(and(eq(entries.accountId, selected.id), eq(entries.economicKind, "opening"))).get()?.amount ?? 0n,
    };
  });
}

export const flowDirections = { in: "入金", out: "出金", internal: "内部划转" } as const;
type FlowDirection = keyof typeof flowDirections;

function accountChanges(lines: Line[], accountId: string) {
  const changes = new Map<string, Line>();
  for (const line of lines) {
    if (accountId && line.account_id !== accountId) continue;
    const key = `${line.account_id}:${line.currency}`;
    const previous = changes.get(key)?.amount_minor ?? 0n;
    changes.set(key, { ...line, amount_minor: previous + line.amount_minor });
  }
  return [...changes.values()];
}

export function listFlows(sql: Sqlite, { accountId = "", kind = "", direction = "", categoryId = "", currency = "", number = "", start = "", end = "9999-12-31", page = 1, pageSize = 20, oldestFirst = false }: {
  accountId?: string; kind?: string; direction?: FlowDirection | ""; categoryId?: string; currency?: string; number?: string; start?: string; end?: string; page?: number; pageSize?: number | null; oldestFirst?: boolean;
} = {}) {
  const internal = `t.kind='transfer' OR (t.kind='reversal' AND EXISTS(
    SELECT 1 FROM transactions original WHERE original.id=t.original_id AND original.kind='transfer'
  ))`;
  const directionFilter = direction === "internal" ? `AND (${internal})` : direction ? `AND NOT (${internal}) AND EXISTS(
    SELECT 1 FROM transaction_entries e WHERE e.transaction_id=t.id AND (@account='' OR e.account_id=@account)
    GROUP BY e.account_id,e.currency HAVING SUM(e.amount_minor) ${direction === "in" ? ">" : "<"} 0
  )` : "";
  const filters = `((@account='' AND @currency='') OR EXISTS(
      SELECT 1 FROM transaction_entries e WHERE e.transaction_id=t.id AND (@account='' OR e.account_id=@account) AND (@currency='' OR e.currency=@currency)
    )) AND (@kind='' OR t.kind=@kind) AND (@category='' OR t.category_id=@category) AND (@number='' OR t.number=@number) AND t.business_date BETWEEN @start AND @end ${directionFilter}`;
  const values = { account: accountId, category: categoryId, currency, kind, number, start, end };
  const count = sql.prepare<typeof values, { count: bigint }>(`SELECT COUNT(*) AS count FROM transactions t WHERE ${filters}`).get(values)!.count;
  const pages = pageSize ? Math.max(1, Math.ceil(Number(count) / pageSize)) : 1;
  const current = Math.min(Math.max(page, 1), pages);
  const order = oldestFirst ? "ASC" : "DESC";
  const rows = sql.prepare<typeof values & { limit: number; offset: number }, Flow>(`
    SELECT t.id,t.number,t.business_date,t.kind,(${internal}) AS internal,t.note,c.name AS category,COALESCE(o.number,r.number,pr.number) AS original_number,
      COALESCE(p.order_id,pc.order_id) AS order_id, pp.purchase_id,
      CASE WHEN p.original_payment_id IS NOT NULL THEN '订单退款' WHEN p.transaction_id IS NOT NULL THEN '客户收款'
        WHEN cp.transaction_id IS NOT NULL AND t.kind='reversal' THEN '项目付款冲销' WHEN cp.transaction_id IS NOT NULL THEN '项目费用付款'
        WHEN pp.kind='payment' THEN '采购付款' WHEN pp.kind='refund' THEN '供应商退款' WHEN pp.kind='reversal' THEN '采购付款冲销' END AS linked_kind,
      EXISTS(SELECT 1 FROM transactions reversal WHERE reversal.original_id=t.id) AS was_reversed
    FROM transactions t LEFT JOIN categories c ON t.category_id=c.id LEFT JOIN transactions o ON t.original_id=o.id
    LEFT JOIN order_payments p ON p.transaction_id=t.id LEFT JOIN transactions r ON r.id=p.original_payment_id
    LEFT JOIN project_cost_payments cp ON cp.transaction_id=t.id LEFT JOIN project_costs pc ON pc.id=cp.cost_id
    LEFT JOIN purchase_payments pp ON pp.transaction_id=t.id LEFT JOIN transactions pr ON pr.id=pp.original_id
    WHERE ${filters} ORDER BY t.business_date ${order}, t.seq ${order} LIMIT @limit OFFSET @offset
  `).all({ ...values, limit: pageSize ?? -1, offset: (current - 1) * (pageSize ?? 0) });
  const lines = sql.prepare<[string], Line>(`
    SELECT a.name,a.id AS account_id,e.economic_kind,e.amount_minor,e.base_amount_minor,e.currency,e.rate,c.minor_digits AS digits FROM transaction_entries e
    JOIN accounts a ON a.id=e.account_id JOIN currencies c ON c.code=e.currency WHERE e.transaction_id=? ORDER BY e.line_no
  `);
  return { rows: rows.map((row) => {
    const entries = lines.all(row.id);
    return { ...row, lines: entries, changes: accountChanges(entries, accountId) };
  }), page: current, pages, count };
}

export function flowLabel(row: ReturnType<typeof listFlows>["rows"][number]) {
  if (row.linked_kind) return row.linked_kind;
  const principalCurrencies = new Set(row.lines.filter((line) => line.economic_kind === "principal").map((line) => line.currency));
  return row.kind === "transfer" && principalCurrencies.size > 1 ? "货币兑换" : transactionKinds[row.kind];
}

type CashChange = { amount_minor: bigint; economic_kind: string };
export function cashPeriod(sql: Sqlite, start: string, end: string) {
  const changes = sql.prepare<[string, string], CashChange>(`
    SELECT e.base_amount_minor AS amount_minor,e.economic_kind FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id
    WHERE t.business_date BETWEEN ? AND ?
  `).iterate(start, end);
  return summarizeCash(changes);
}

export function summarizeCash(changes: Iterable<CashChange>) {
  const totals = { incoming: 0n, outgoing: 0n, revenue: 0n, cost: 0n, owner: 0n, adjusted: 0n, other: 0n };
  for (const { amount_minor: amount, economic_kind: kind } of changes) {
    if (kind === "adjustment") totals.adjusted += amount;
    if (["adjustment", "principal", "opening"].includes(kind)) continue;
    if (amount > 0n) totals.incoming += amount;
    else totals.outgoing -= amount;
    if (kind === "income") totals.revenue += amount;
    if (kind === "expense" || kind === "fee") totals.cost -= amount;
    if (kind === "owner") totals.owner += amount;
    if (kind === "other") totals.other += amount;
  }
  return { ...totals, net: totals.incoming - totals.outgoing };
}

export function dashboard(sql: Sqlite, month = today().slice(0, 7)) {
  const accounts = accountOverview(sql);
  const total = accounts.reduce((sum, account) => sum + (account.estimatedCny ?? 0n), 0n);
  return { total, accounts, unvalued: accounts.filter((row) => row.estimatedCny === null), ...cashPeriod(sql, `${month}-01`, `${month}-31`), rows: listFlows(sql, { pageSize: 6 }).rows };
}

export function reconciliationHistory(sql: Sqlite) {
  return sql.prepare<[], { id: string; account: string; business_date: string; book_minor: bigint; actual_minor: bigint; note: string; currency: string; digits: bigint; adjustment: string | null; adjustment_reversed: bigint }>(`
    SELECT r.id,a.name AS account,r.business_date,r.book_minor,r.actual_minor,r.note,a.currency,c.minor_digits AS digits,t.number AS adjustment,
      EXISTS(SELECT 1 FROM transactions reversal WHERE reversal.original_id=t.id) AS adjustment_reversed
    FROM reconciliations r JOIN accounts a ON a.id=r.account_id JOIN currencies c ON c.code=a.currency LEFT JOIN transactions t ON t.id=r.adjustment_id
    ORDER BY r.business_date DESC,r.created_at DESC,r.rowid DESC LIMIT 30
  `).all();
}
