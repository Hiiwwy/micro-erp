import type { Sqlite } from "../db/database";
import { proportional } from "../domain/quantity";

type Basis = { id: string; native: bigint; base: bigint };
type GrossReceipt = Basis & { remaining: bigint };
type RawPayment = Basis & { original_id: string | null; date: string };

function deliveriesAsOf(sql: Sqlite, orderId: string, date: string) {
  const batches = sql.prepare<[string, string], Basis>(`
    SELECT d.id,COALESCE(e.original_revenue_minor,e.revenue_minor) AS native,e.revenue_minor AS base
    FROM recognition_events e JOIN order_deliveries d ON d.id=e.delivery_id
    WHERE d.order_id=? AND e.business_date<=? ORDER BY d.business_date,d.rowid,e.seq
  `).all(orderId, date);
  const byBatch = new Map<string, Basis>();
  for (const batch of batches) {
    const existing = byBatch.get(batch.id);
    byBatch.set(batch.id, { id: batch.id, native: (existing?.native || 0n) + batch.native, base: (existing?.base || 0n) + batch.base });
  }
  return [...byBatch.values()].filter((row) => row.native > 0n);
}

function allocate(receipts: Iterable<GrossReceipt>, batches: Basis[]) {
  let batchIndex = 0;
  let matchedInBatch = 0n;
  let gain = 0n;
  let matchedRevenue = 0n;
  const matched = new Map<string, bigint>();
  for (const receipt of receipts) {
    let matchedInReceipt = 0n;
    while (matchedInReceipt < receipt.remaining && batchIndex < batches.length) {
      const batch = batches[batchIndex];
      const unused = receipt.remaining - matchedInReceipt;
      const uncollected = batch.native - matchedInBatch;
      const share = unused < uncollected ? unused : uncollected;
      const cash = proportional(receipt.base, matchedInReceipt + share, receipt.native) - proportional(receipt.base, matchedInReceipt, receipt.native);
      const carrying = proportional(batch.base, matchedInBatch + share, batch.native) - proportional(batch.base, matchedInBatch, batch.native);
      gain += cash - carrying;
      matchedRevenue += carrying;
      matchedInReceipt += share;
      matchedInBatch += share;
      if (matchedInBatch === batch.native) {
        batchIndex++;
        matchedInBatch = 0n;
      }
    }
    matched.set(receipt.id, matchedInReceipt);
  }
  return { gain, matched, matchedRevenue };
}

/** Derive cumulative settled differences from posted gross receipts and delivery snapshots. */
function settlementAsOf(sql: Sqlite, orderId: string, date: string) {
  const payments = sql.prepare<[string, string], RawPayment>(`
    SELECT t.id,t.business_date AS date,COALESCE(st.order_minor,t.original_minor) AS native,abs(e.base_amount_minor) AS base,
      p.original_payment_id AS original_id
    FROM order_payments p JOIN transactions t ON t.id=p.transaction_id
    JOIN transaction_entries e ON e.transaction_id=t.id AND e.line_no=1
    LEFT JOIN order_settlement_terms st ON st.transaction_id=t.id
    WHERE p.order_id=? AND t.business_date<=? ORDER BY t.business_date,t.seq
  `).all(orderId, date);
  const receipts = new Map<string, GrossReceipt>();
  const byDate = new Map<string, Basis[]>();
  function batches(day: string) {
    const stored = byDate.get(day);
    if (stored) return stored;
    const rows = deliveriesAsOf(sql, orderId, day);
    byDate.set(day, rows);
    return rows;
  }

  let refundSpread = 0n;
  for (const payment of payments) {
    if (!payment.original_id) {
      receipts.set(payment.id, { ...payment, remaining: payment.native });
      continue;
    }
    const origin = receipts.get(payment.original_id);
    if (!origin) continue;
    const matched = allocate(receipts.values(), batches(payment.date)).matched.get(origin.id) || 0n;
    const appliedReturn = payment.native - (origin.remaining - matched);
    if (appliedReturn > 0n) {
      const originalCash = proportional(origin.base, matched, origin.native) - proportional(origin.base, matched - appliedReturn, origin.native);
      const returnedCash = proportional(payment.base, appliedReturn, payment.native);
      refundSpread += originalCash - returnedCash;
    }
    origin.remaining -= payment.native;
  }
  const delivered = batches(date);
  const matched = allocate(receipts.values(), delivered);
  return { receipts, delivered, ...matched, gain: matched.gain + refundSpread };
}

export function orderSettlementGain(sql: Sqlite, orderId: string, date: string) {
  return settlementAsOf(sql, orderId, date).gain;
}

export function contractBalances(sql: Sqlite, orderId: string, date: string, total: bigint) {
  const { receipts, delivered, matched, matchedRevenue } = settlementAsOf(sql, orderId, date);
  const earned = delivered.reduce((sum, row) => sum + row.base, 0n);
  let pendingContract = total - delivered.reduce((sum, row) => sum + row.native, 0n);
  let advance = 0n;
  let excess = 0n;
  for (const receipt of receipts.values()) {
    const covered = matched.get(receipt.id) || 0n;
    const available = receipt.remaining - covered;
    const applied = pendingContract < available ? pendingContract : available;
    const recognizedCash = proportional(receipt.base, covered, receipt.native);
    const inContract = proportional(receipt.base, covered + applied, receipt.native);
    advance += inContract - recognizedCash;
    excess += proportional(receipt.base, receipt.remaining, receipt.native) - inContract;
    pendingContract -= applied;
  }
  return { receivable: earned - matchedRevenue, advance, excess };
}

export function settlementPeriod(sql: Sqlite, start: string, end: string) {
  const before = new Date(`${start}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const prior = before.toISOString().slice(0, 10);
  return sql.prepare<[], { id: string; number: string; name: string }>(`
    SELECT o.id,o.number,o.name FROM orders o WHERE o.currency<>'CNY' OR EXISTS(
      SELECT 1 FROM order_payments p JOIN transaction_entries e ON e.transaction_id=p.transaction_id AND e.line_no=1
      WHERE p.order_id=o.id AND e.currency<>'CNY'
    ) ORDER BY o.business_date DESC,o.number
  `).all().map((order) => ({ ...order, amount: orderSettlementGain(sql, order.id, end) - orderSettlementGain(sql, order.id, prior) }));
}
