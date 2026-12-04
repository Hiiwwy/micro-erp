import { cnyEquivalent } from "../domain/currency";
import type { Sqlite } from "../db/database";
import { currencies, rateAsOf } from "./currencies";
import { listOrders, receivables } from "./orders";
import { payables } from "./purchase-ledger";
import { accountOverview, listFlows } from "./queries";
import { recognitionPeriod } from "./recognition";
import { cashSeries, inventoryAsOf, operatingPeriod, reportProjects } from "./reports";

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n);

type Breakdown = { name: string; amount: bigint };
function totalsByName(entries: Breakdown[]) {
  const totals = new Map<string, bigint>();
  for (const { name, amount } of entries) totals.set(name, (totals.get(name) || 0n) + amount);
  return [...totals].map(([name, amount]) => ({ name, amount })).filter((row) => row.amount !== 0n)
    .sort((a, b) => a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.name.localeCompare(b.name, "zh-CN"));
}

export function overviewPeriod(sql: Sqlite, start: string, end: string) {
  const accounts = accountOverview(sql, end);
  const balances = accounts.map((row) => row.estimatedCny);
  const total = sum(balances.filter((value) => value !== null));
  const unvalued = balances.filter((value) => value === null).length;
  const { cash, project, revenue, profit } = operatingPeriod(sql, start, end);
  const pendingReceipts = receivables(sql, end);
  const pendingBills = payables(sql, end).filter((row) => row.payable > 0n);
  const rateCache = new Map(currencies(sql).map((row) => [row.code, { digits: row.digits, quote: rateAsOf(sql, row.code, end) }]));
  function valuation(rows: { currency: string; amount: bigint }[]) {
    const byCurrency = new Map<string, bigint>();
    for (const row of rows) byCurrency.set(row.currency, (byCurrency.get(row.currency) || 0n) + row.amount);
    let total = 0n;
    let missing = 0;
    for (const [code, amount] of byCurrency) {
      const basis = rateCache.get(code);
      if (basis?.quote) total += cnyEquivalent(amount, basis.digits, basis.quote.rate);
      else if (amount) missing++;
    }
    return { total, missing };
  }
  const dueReceipts = valuation(pendingReceipts.map((row) => ({ currency: row.currency, amount: row.remaining })));
  const payable = sum(pendingBills.map((row) => row.payable));
  const stock = inventoryAsOf(sql, end);
  const inventory = sum(stock.map((row) => row.value));
  const window = { start, end };
  const firstContracts = sql.prepare<typeof window, { amount: bigint; currency: string }>(`
    SELECT r.total_minor AS amount,o.currency FROM orders o JOIN order_revisions r ON r.id=(
      SELECT first.id FROM order_revisions first WHERE first.order_id=o.id ORDER BY first.seq LIMIT 1
    ) WHERE o.confirmed_date BETWEEN @start AND @end
  `).all(window);
  const orders = listOrders(sql);
  const projectNames = new Map(orders.map((row) => [row.id, row.name]));
  const costGroups = totalsByName(sql.prepare<typeof window, Breakdown>(`
    SELECT CASE WHEN e.economic_kind='fee' THEN '手续费' ELSE COALESCE(c.name,'未分类经营支出') END AS name,-e.base_amount_minor AS amount
    FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id LEFT JOIN categories c ON c.id=t.category_id
    WHERE t.business_date BETWEEN @start AND @end AND e.economic_kind IN ('expense','fee')
  `).all(window));
  const projectProfit = reportProjects(sql).flatMap((row) => {
    const totals = recognitionPeriod(sql, start, end, row.id);
    return totals.revenue || totals.cost ? [{ name: row.name, amount: totals.profit }] : [];
  }).sort((a, b) => a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.name.localeCompare(b.name, "zh-CN"));
  const deadline = new Date(`${end}T00:00:00Z`);
  deadline.setUTCDate(deadline.getUTCDate() + 14);
  const upper = deadline.toISOString().slice(0, 10);
  const due = [
    ...pendingReceipts.map((row) => ({ id: row.id, label: row.customer + " · " + (projectNames.get(row.orderId) || row.order), date: row.due_date, amount: row.remaining, currency: row.currency, digits: row.digits, kind: "待收", href: `/orders/${row.orderId}#payment-plans` })),
    ...pendingBills.map((row) => ({ id: row.id, label: row.supplier + " · " + row.number, date: row.due_date, amount: row.payable, currency: "CNY", digits: 2, kind: "待付", href: `/purchases?id=${row.id}#settlements` })),
  ].filter((row) => row.date && row.date <= upper).sort((a, b) => a.date.localeCompare(b.date));
  return {
    accounts, total, unvalued, cash, project, revenue, profit, receivable: dueReceipts.total, receivableMissing: dueReceipts.missing, payable, inventory,
    contracts: valuation(firstContracts),
    activeOrders: orders.filter((row) => ["confirmed", "purchasing", "production", "ready"].includes(row.status)).length,
    orders: orders.filter((row) => row.business_date >= start && row.business_date <= end).slice(0, 6),
    rows: listFlows(sql, { start, end, pageSize: 6 }).rows,
    due, series: cashSeries(sql, start, end),
    stockGroups: totalsByName(stock.map((row) => ({ name: row.category || "未分类", amount: row.value }))),
    costGroups, projectProfit,
  };
}
