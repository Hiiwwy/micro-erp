import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sqlite } from "../db/database";
import { cnyEquivalent, parseCurrencyAmount } from "../domain/currency";
import { BusinessError, checkBusinessDate, MAX_MINOR, parseMoney } from "../domain/money";
import { runCommand } from "./commands";
import { currency, transactionRate } from "./currencies";
import { netCost, type CostSource } from "./project-cost";

type Amount = { amount: bigint };
type Totals = { revenue: bigint; cost: bigint; profit: bigint };
type Delivery = { id: string; business_date: string; rowid: bigint; is_final: bigint; order_id: string; number: string; status: string; currency: string; total: bigint; revision_id: string };
type Recognition = { id: string; business_date: string; kind: "confirmation" | "adjustment"; revenue_minor: bigint; original_revenue_minor: bigint | null; exchange_rate: string | null; note: string; delivery_id: string };
type CostEffect = { event_id: string; cost_id: string; amount_minor: bigint };

const command = z.object({
  type: z.enum(["recognize_delivery", "adjust_recognition"]), orderId: z.uuid(), deliveryId: z.uuid(),
  date: z.string().max(10), amount: z.string().trim().max(20), reduceRevenue: z.boolean(), rate: z.string().trim().max(24).default(""), note: z.string().trim().min(2).max(500),
  costs: z.array(z.object({ id: z.uuid(), amount: z.string().trim().max(20), reduce: z.boolean() })).max(200),
});

function sum(rows: Amount[]) {
  return rows.reduce((total, { amount }) => total + amount, 0n);
}

export function recognizedOrderAmount(sql: Sqlite, orderId: string) {
  return sum(sql.prepare<[string], Amount>(`SELECT COALESCE(e.original_revenue_minor,e.revenue_minor) AS amount FROM recognition_events e
    JOIN order_deliveries d ON d.id=e.delivery_id WHERE d.order_id=?`).all(orderId));
}

export function recognitionPeriod(sql: Sqlite, start: string, end: string, orderId?: string): Totals {
  const where = `JOIN order_deliveries d ON d.id=e.delivery_id WHERE e.business_date BETWEEN @start AND @end AND (@order IS NULL OR d.order_id=@order)`;
  const filter = { start, end, order: orderId || null };
  const revenue = sum(sql.prepare<typeof filter, Amount>(`SELECT e.revenue_minor AS amount FROM recognition_events e ${where}`).all(filter));
  const cost = sum(sql.prepare<typeof filter, Amount>(`SELECT c.amount_minor AS amount FROM recognition_costs c
    JOIN recognition_events e ON e.id=c.event_id ${where}`).all(filter));
  return { revenue, cost, profit: revenue - cost };
}

export function grossMargin(profit: bigint, revenue: bigint) {
  if (revenue <= 0n) return "—";
  const absolute = profit < 0n ? -profit : profit;
  const percent = (absolute * 20_000n + revenue) / (2n * revenue);
  return `${profit < 0n && percent !== 0n ? "−" : ""}${percent / 100n}.${String(percent % 100n).padStart(2, "0")}%`;
}

export function recognitionForOrder(sql: Sqlite, orderId: string) {
  const events = sql.prepare<[string], Recognition>(`SELECT e.id,e.business_date,e.kind,e.revenue_minor,e.original_revenue_minor,e.exchange_rate,e.note,e.delivery_id
    FROM recognition_events e JOIN order_deliveries d ON d.id=e.delivery_id WHERE d.order_id=? ORDER BY e.business_date,e.seq`).all(orderId);
  const effects = sql.prepare<[string], CostEffect & { delivery_id: string; business_date: string }>(`SELECT c.*,e.delivery_id,e.business_date FROM recognition_costs c
    JOIN recognition_events e ON e.id=c.event_id JOIN order_deliveries d ON d.id=e.delivery_id WHERE d.order_id=? ORDER BY e.business_date,e.seq`).all(orderId);
  const cost = effects.reduce((total, line) => total + line.amount_minor, 0n);
  const revenue = events.reduce((total, event) => total + event.revenue_minor, 0n);
  return { revenue, originalRevenue: events.reduce((total, event) => total + (event.original_revenue_minor ?? event.revenue_minor), 0n), cost, profit: revenue - cost, effects, events: events.map((event) => ({ ...event,
    cost: effects.filter((line) => line.event_id === event.id).reduce((total, line) => total + line.amount_minor, 0n) })) };
}

function findDelivery(sql: Sqlite, orderId: string, deliveryId: string) {
  return sql.prepare<[string, string], Delivery>(`SELECT d.id,d.business_date,d.rowid,d.is_final,d.order_id,o.number,o.status,o.currency,
    r.total_minor AS total,r.id AS revision_id FROM order_deliveries d JOIN orders o ON o.id=d.order_id
    JOIN order_revisions r ON r.seq=(SELECT MAX(seq) FROM order_revisions WHERE order_id=o.id) WHERE o.id=? AND d.id=?`).get(orderId, deliveryId);
}

function costsToPost(sql: Sqlite, orderId: string, delivery: Delivery, date: string, isInitial: boolean, entries: z.infer<typeof command>["costs"]) {
  const { effects } = recognitionForOrder(sql, orderId);
  const result: { id: string; amount: bigint }[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.amount) continue;
    const amount = parseMoney(entry.amount) * (entry.reduce ? -1n : 1n);
    if (amount === 0n) continue;
    if (isInitial && amount < 0n) throw new BusinessError("首次确认只能结转已发生费用");
    if (seen.has(entry.id)) throw new BusinessError("同一项费用在单次确认中只能录入一次");
    seen.add(entry.id);
    const cost = sql.prepare<[string, string], CostSource & { business_date: string }>(
      "SELECT id,business_date,amount_minor,inventory_issue_id FROM project_costs WHERE order_id=? AND id=?",
    ).get(orderId, entry.id);
    if (!cost || cost.business_date > date) throw new BusinessError("只能结转本项目在入账日或以前发生的费用");
    const related = effects.filter((line) => line.cost_id === entry.id);
    const allocated = related.reduce((total, line) => total + line.amount_minor, 0n);
    const inBatch = related.filter((line) => line.delivery_id === delivery.id).reduce((total, line) => total + line.amount_minor, 0n);
    const limit = netCost(sql,cost);
    if (allocated + amount > limit) throw new BusinessError("结转金额超过该费用尚未结转金额");
    if (inBatch + amount < 0n) throw new BusinessError("冲减金额超过该批原已结转费用");
    let running = related.filter((line) => line.business_date <= date).reduce((total, line) => total + line.amount_minor, amount);
    if (running < 0n || running > limit) throw new BusinessError("该入账日可结转的费用不足");
    for (const later of related.filter((line) => line.business_date > date)) {
      running += later.amount_minor;
      if (running < 0n || running > limit) throw new BusinessError("该调整会使后续期间重复结转费用");
    }
    result.push({ id: entry.id, amount });
  }
  return result;
}

export function runRecognitionCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = command.parse(raw);
  return runCommand(sql, key, input, () => {
    const delivery = findDelivery(sql, input.orderId, input.deliveryId);
    if (!delivery || delivery.status === "cancelled") throw new BusinessError("请选择有效订单的交付批次");
    const initial = input.type === "recognize_delivery";
    const events = sql.prepare<[string], Recognition>("SELECT * FROM recognition_events WHERE delivery_id=? ORDER BY business_date,seq").all(delivery.id);
    if (initial && events.length) throw new BusinessError("该批次已确认，可另记一笔更正");
    if (!initial && !events.length) throw new BusinessError("请先确认原交付批次");
    if (initial && sql.prepare(`SELECT 1 FROM order_deliveries d WHERE d.order_id=?
      AND (d.business_date<? OR (d.business_date=? AND d.rowid<?))
      AND NOT EXISTS(SELECT 1 FROM recognition_events e WHERE e.delivery_id=d.id AND e.kind='confirmation') LIMIT 1`)
      .get(input.orderId, delivery.business_date, delivery.business_date, delivery.rowid)) {
      throw new BusinessError("请先确认更早的交付批次");
    }
    const date = initial ? delivery.business_date : input.date;
    checkBusinessDate(date);
    if (!initial && date < events.at(-1)!.business_date) throw new BusinessError("更正日期不能早于该批上一笔确认记录");
    const { digits } = currency(sql, delivery.currency);
    const amount = (input.amount ? parseCurrencyAmount(input.amount, digits) : 0n) * (input.reduceRevenue ? -1n : 1n);
    if (initial && (input.reduceRevenue || !input.amount)) throw new BusinessError("请填写本批对应的合同金额，可填零");
    const batchRevenue = events.reduce((total, row) => total + (row.original_revenue_minor ?? row.revenue_minor), 0n);
    const existing = recognizedOrderAmount(sql, input.orderId);
    if (batchRevenue + amount < 0n) throw new BusinessError("收入调整不能冲减超过原批次确认金额");
    if (existing + amount > delivery.total) throw new BusinessError("累计确认收入不能超过有效合同金额");
    if (initial && delivery.is_final && existing + amount !== delivery.total) throw new BusinessError("最终交付金额须等于尚未确认的合同金额");
    const costs = costsToPost(sql, input.orderId, delivery, date, initial, input.costs);
    if (!initial && amount === 0n && !costs.length) throw new BusinessError("请输入要调整的收入或成本金额");

    const rate = initial ? transactionRate(sql, delivery.currency, delivery.business_date, input.rate) : events[0].exchange_rate || "1";
    const batchBase = cnyEquivalent(batchRevenue + amount, digits, rate);
    if (batchBase > MAX_MINOR) throw new BusinessError("本批确认的本位币收入超出可入账范围");
    const baseDelta = batchBase - sum(events.map((event) => ({ amount: event.revenue_minor })));
    const id = randomUUID();
    sql.prepare(`INSERT INTO recognition_events (id,delivery_id,revision_id,business_date,kind,revenue_minor,note,original_revenue_minor,exchange_rate)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, delivery.id, delivery.revision_id, date, initial ? "confirmation" : "adjustment", baseDelta, input.note, amount, rate);
    const insert = sql.prepare("INSERT INTO recognition_costs VALUES (?,?,?)");
    for (const cost of costs) insert.run(id, cost.id, cost.amount);
    return { id, label: initial ? `已确认 ${date} 交付` : `已登记 ${date} 调整`, href: `/orders/${input.orderId}#recognition` };
  });
}
