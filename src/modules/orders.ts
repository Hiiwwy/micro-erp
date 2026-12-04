import { randomUUID } from "node:crypto";
import type { Sqlite } from "../db/database";
import { parseCurrencyAmount } from "../domain/currency";
import { BusinessError, checkBusinessDate, checkCalendarDate, MAX_MINOR, parseMoney, today } from "../domain/money";
import { orderCommand, type OrderCommand, type OrderStatus } from "../domain/orders";
import { nextNumber, runCommand } from "./commands";
import { currency } from "./currencies";
import { accountCurrency, post, quoteEntry } from "./funds";
import { recognitionForOrder, recognizedOrderAmount } from "./recognition";
import { netCost, type CostSource } from "./project-cost";

type Input<T extends OrderCommand["type"]> = Extract<OrderCommand, { type: T }>;
type Customer = { id: string; name: string; person: string; phone: string; email: string; region: string; address: string; currency: string; terms: string; note: string; archived: bigint };
type Order = { id: string; number: string; customer_id: string; customer: string; name: string; currency: string; business_date: string; expected_date: string; confirmed_date: string | null; status: OrderStatus; note: string; estimated_remaining_minor: bigint | null };
type Revision = { id: string; business_date: string; total_minor: bigint; reason: string };
type Plan = { id: string; position: bigint; label: string; due_date: string; amount_minor: bigint };
type Item = { description: string; quantity: bigint; unit_minor: bigint; total_minor: bigint };
type Position = { receiptId: string; scheduleId: string | null; amount: bigint };

export function listCustomers(sql: Sqlite) {
  return sql.prepare<[], Customer>(`SELECT c.id,c.name,c.person,c.phone,c.email,c.region,c.address,c.currency,c.terms,c.note,r.archived
    FROM contacts c JOIN contact_roles r ON r.contact_id=c.id WHERE r.role='customer' ORDER BY r.archived,c.name`).all();
}

function customerCommand(sql: Sqlite, input: Input<"new_customer"> | Input<"edit_customer"> | Input<"customer_status">) {
  if (input.type !== "new_customer" && !sql.prepare("SELECT 1 FROM contact_roles WHERE contact_id=? AND role='customer'").get(input.id)) {
    throw new BusinessError("找不到客户档案");
  }
  if (input.type === "customer_status") {
    sql.prepare("UPDATE contact_roles SET archived=? WHERE contact_id=? AND role='customer'").run(input.archived ? 1 : 0, input.id);
    return { id: input.id, label: input.archived ? "客户已归档" : "客户已启用" };
  }
  const id = input.type === "new_customer" ? randomUUID() : input.id;
  const values = [input.name, input.person, input.phone, input.email, input.region, input.address, input.currency, input.terms, input.note, id];
  if (input.type === "new_customer") {
    sql.prepare(`INSERT INTO contacts (name,person,phone,email,region,address,currency,terms,note,id) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...values);
    sql.prepare("INSERT INTO contact_roles (contact_id,role) VALUES (?,'customer')").run(id);
  } else {
    sql.prepare(`UPDATE contacts SET name=?,person=?,phone=?,email=?,region=?,address=?,currency=?,terms=?,note=? WHERE id=?`).run(...values);
  }
  return { id, label: input.name, href: `/customers?id=${id}` };
}

const orderSelect = "SELECT o.*,c.name AS customer FROM orders o JOIN contacts c ON c.id=o.customer_id";

export function getOrder(sql: Sqlite, id: string) {
  const order = sql.prepare<[string], Order>(`${orderSelect} WHERE o.id=?`).get(id);
  if (!order) throw new BusinessError("找不到订单");
  return order;
}

function latestRevision(sql: Sqlite, orderId: string, date = "9999-12-31") {
  const revision = sql.prepare<[string, string], Revision>("SELECT * FROM order_revisions WHERE order_id=? AND business_date<=? ORDER BY seq DESC LIMIT 1").get(orderId, date);
  if (!revision) throw new Error("订单缺少生效版本");
  return revision;
}

function planAmounts(sql: Sqlite, revisionId: string) {
  return sql.prepare<[string], Plan>(`
    SELECT s.id,s.position,s.label,s.due_date,p.amount_minor FROM order_plan_amounts p JOIN payment_schedules s ON s.id=p.schedule_id
    WHERE p.revision_id=? ORDER BY s.due_date='',s.due_date,s.position
  `).all(revisionId);
}

function itemRows(sql: Sqlite, revisionId: string) {
  return sql.prepare<[string], Item>("SELECT description,quantity,unit_minor,total_minor FROM order_items WHERE revision_id=? ORDER BY position").all(revisionId);
}

function positions(sql: Sqlite, orderId: string, date = "9999-12-31"): Position[] {
  return sql.prepare<[string, string], Position>(`
    SELECT a.receipt_id AS receiptId,a.schedule_id AS scheduleId,SUM(a.amount_minor) AS amount
    FROM order_allocations a JOIN order_payments p ON p.transaction_id=a.receipt_id
    JOIN transactions t ON t.id=p.transaction_id
    LEFT JOIN transactions event ON event.id=a.event_payment_id LEFT JOIN order_revisions v ON v.id=a.event_revision_id
    WHERE p.order_id=? AND COALESCE(event.business_date,v.business_date)<=?
    GROUP BY a.receipt_id,a.schedule_id HAVING SUM(a.amount_minor)>0 ORDER BY t.seq,MAX(a.seq)
  `).all(orderId, date);
}

function addAllocation(sql: Sqlite, receipt: string, payment: string | null, revision: string | null, schedule: string | null, amount: bigint) {
  if (amount !== 0n) sql.prepare(`INSERT INTO order_allocations (receipt_id,event_payment_id,event_revision_id,schedule_id,amount_minor)
    VALUES (?,?,?,?,?)`).run(receipt, payment, revision, schedule, amount);
}

function planProgress(plan: Plan[], current: Position[]) {
  const allocated = new Map<string, bigint>();
  for (const row of current) if (row.scheduleId) allocated.set(row.scheduleId, (allocated.get(row.scheduleId) || 0n) + row.amount);
  return plan.map((row) => {
    const paid = allocated.get(row.id) || 0n;
    return { ...row, paid, remaining: row.amount_minor - paid };
  });
}

function insertRevision(sql: Sqlite, id: string, date: string, total: bigint, reason: string, details: Item[]) {
  const revision = randomUUID();
  sql.prepare("INSERT INTO order_revisions (id,order_id,business_date,total_minor,reason) VALUES (?,?,?,?,?)").run(revision, id, date, total, reason);
  const insert = sql.prepare("INSERT INTO order_items VALUES (?,?,?,?,?,?)");
  details.forEach((row, index) => insert.run(revision, index + 1, row.description, row.quantity, row.unit_minor, row.total_minor));
  return revision;
}

function positive(value: string, digits = 2) {
  const amount = parseCurrencyAmount(value, digits);
  if (amount <= 0n) throw new BusinessError("金额须大于零");
  return amount;
}

function result(order: Order, label = order.number) {
  return { id: order.id, label, href: `/orders/${order.id}` };
}

function createOrder(sql: Sqlite, input: Input<"create_order">) {
  checkBusinessDate(input.date);
  if (input.expected) checkCalendarDate(input.expected);
  if (input.expected && input.expected < input.date) throw new BusinessError("预计交付日期不能早于订单日期");
  if (!sql.prepare(`SELECT 1 FROM contact_roles WHERE contact_id=? AND role='customer' AND archived=0`).get(input.customerId)) {
    throw new BusinessError("请选择可用的客户");
  }
  const { digits } = currency(sql, input.currency);
  const items = input.items.map(({ description, quantity, unit }) => {
    const units = BigInt(quantity);
    if (units <= 0n) throw new BusinessError("订单明细数量须为正整数");
    const price = parseCurrencyAmount(unit, digits);
    return { description, quantity: units, unit_minor: price, total_minor: units * price };
  });
  const total = items.reduce((sum, row) => sum + row.total_minor, 0n);
  if (total === 0n || total > MAX_MINOR) throw new BusinessError("合同金额须大于零且在可入账范围内");
  const plan = input.plans.length ? input.plans.map(({ label, due, amount }) => ({ label, due, amount: positive(amount, digits) }))
    : [{ label: "全款", due: "", amount: total }];
  for (const row of plan) if (row.due) checkCalendarDate(row.due);
  if (plan.reduce((sum, row) => sum + row.amount, 0n) !== total) throw new BusinessError("付款计划金额合计必须等于合同金额");

  const id = randomUUID();
  const number = nextNumber(sql, "ORD", input.date);
  sql.prepare(`INSERT INTO orders (id,number,customer_id,name,currency,business_date,expected_date,confirmed_date,status,note)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, number, input.customerId, input.name, input.currency, input.date, input.expected, input.confirm ? input.date : null,
      input.confirm ? "confirmed" : "draft", input.note);
  const revision = insertRevision(sql, id, input.date, total, "初始合同", items);
  plan.forEach((row, index) => {
    const scheduleId = randomUUID();
    sql.prepare("INSERT INTO payment_schedules VALUES (?,?,?,?,?)").run(scheduleId, id, index + 1, row.label, row.due);
    sql.prepare("INSERT INTO order_plan_amounts VALUES (?,?,?)").run(revision, scheduleId, row.amount);
  });
  return result(getOrder(sql, id));
}

function effectiveDay(order: Order, day: string) {
  checkBusinessDate(day);
  if (day < (order.confirmed_date || order.business_date)) throw new BusinessError("业务日期不能早于订单生效日期");
}

function assertOpen(order: Order) {
  if (!order.confirmed_date || order.status === "cancelled") throw new BusinessError("请先确认有效订单");
}

function updateStatus(sql: Sqlite, order: Order, input: Input<"order_status">) {
  effectiveDay(order, input.date);
  const canConfirm = order.status === "draft" || order.status === "pending";
  const active = ["confirmed", "purchasing", "production", "ready"].includes(order.status);
  const valid = ((input.status === "pending" || input.status === "confirmed") && canConfirm)
    || (["purchasing", "production", "ready"].includes(input.status) && active)
    || (input.status === "completed" && order.status === "delivered");
  if (!valid) throw new BusinessError("当前订单状态无法执行这一变更");
  sql.prepare("UPDATE orders SET status=?,confirmed_date=? WHERE id=?").run(input.status, input.status === "confirmed" ? input.date : order.confirmed_date, order.id);
  return result(order);
}

function rebalance(sql: Sqlite, orderId: string, revision: string, plan: Plan[]) {
  const current = positions(sql, orderId);
  const excess = new Map<string, bigint>();
  for (const row of planProgress(plan, current)) {
    if (row.remaining >= 0n) continue;
    let overflow = -row.remaining;
    for (const payment of current.filter((p) => p.scheduleId === row.id).reverse()) {
      const released = payment.amount < overflow ? payment.amount : overflow;
      addAllocation(sql, payment.receiptId, null, revision, row.id, -released);
      addAllocation(sql, payment.receiptId, null, revision, null, released);
      payment.amount -= released;
      overflow -= released;
      if (overflow === 0n) break;
    }
  }
  const reallocated = positions(sql, orderId);
  for (const row of reallocated) if (!row.scheduleId) excess.set(row.receiptId, row.amount);
  for (const row of planProgress(plan, reallocated)) {
    let open = row.remaining;
    for (const [receiptId, available] of excess) {
      if (open <= 0n) break;
      const amount = available < open ? available : open;
      addAllocation(sql, receiptId, null, revision, null, -amount);
      addAllocation(sql, receiptId, null, revision, row.id, amount);
      excess.set(receiptId, available - amount);
      open -= amount;
    }
  }
}

function amendOrder(sql: Sqlite, order: Order, input: Input<"amend_order">) {
  effectiveDay(order, input.date);
  if (order.status === "cancelled") throw new BusinessError("订单已取消");
  if (input.cancel && sql.prepare(`SELECT 1 FROM inventory_reservations WHERE order_id=? GROUP BY material_id HAVING SUM(quantity_micro)>0 LIMIT 1`).get(order.id)) {
    throw new BusinessError("请先释放此订单的库存预留");
  }
  const previous = latestRevision(sql, order.id);
  if (input.date < previous.business_date) throw new BusinessError("改价日期不能早于上一版本");
  const latestPayment = sql.prepare<[string], { date: string }>(`SELECT t.business_date AS date FROM order_payments p
    JOIN transactions t ON t.id=p.transaction_id WHERE p.order_id=? ORDER BY t.business_date DESC,t.seq DESC LIMIT 1`).get(order.id);
  if (latestPayment && input.date < latestPayment.date) throw new BusinessError("改价日期不能早于已登记的最近收退款日期");
  const amount = input.cancel ? 0n : positive(input.amount, currency(sql, order.currency).digits);
  if (amount < recognizedOrderAmount(sql, order.id)) throw new BusinessError("新合同金额低于已确认收入。请按实际折让或取消原因，先更正受影响的批次收入");
  const change = amount - previous.total_minor;
  if (!input.cancel && change === 0n) throw new BusinessError("请填写变更后的合同金额");
  const items = [...itemRows(sql, previous.id), { description: input.cancel ? "取消合同" : "合同价款变更", quantity: 1n, unit_minor: change, total_minor: change }];
  const revision = insertRevision(sql, order.id, input.date, amount, input.note, items);
  const plan = planAmounts(sql, previous.id);
  let reduction = change < 0n ? -change : 0n;
  const latest = plan.at(-1);
  if (latest && change > 0n) latest.amount_minor += change;
  for (const row of [...plan].reverse()) {
    const subtract = row.amount_minor < reduction ? row.amount_minor : reduction;
    row.amount_minor -= subtract;
    reduction -= subtract;
    sql.prepare("INSERT INTO order_plan_amounts VALUES (?,?,?)").run(revision, row.id, row.amount_minor);
  }
  rebalance(sql, order.id, revision, plan);
  if (input.cancel) sql.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(order.id);
  return result(order);
}

function postSettlement(sql: Sqlite, order: Order, input: Input<"order_receipt"> | Input<"order_refund">, amount: bigint) {
  const isRefund = input.type === "order_refund";
  const { code, digits } = accountCurrency(sql, input.accountId);
  if (order.currency !== code && !input.accountAmount) throw new BusinessError("跨币种核销须填写资金账户原币的实际毛额");
  const gross = input.accountAmount ? positive(input.accountAmount, digits) : amount;
  if (order.currency === code && gross !== amount) throw new BusinessError("订单与账户同币时，核销额须等于资金毛额");
  const paidCurrency = input.paidCurrency || code;
  if (paidCurrency !== code && !input.paidAmount) throw new BusinessError("实际支付币种不同时须填写原币支付金额");
  const paid = input.paidAmount ? positive(input.paidAmount, currency(sql, paidCurrency).digits) : gross;
  if (paidCurrency === code && paid !== gross) throw new BusinessError("实付与账户同币时，实付额须等于资金毛额");
  const fee = !isRefund && input.fee ? parseCurrencyAmount(input.fee, digits) : 0n;
  if (fee > gross) throw new BusinessError("手续费不能大于收款金额");
  const convert = quoteEntry(sql, code, input.date, input.rate);
  const signed = isRefund ? -gross : gross;
  const posted = post(sql, { kind: isRefund ? "other_out" : "other_in", date: input.date, amount: paid,
    currency: paidCurrency, note: input.note, entries: [
      { accountId: input.accountId, amount: signed, economicKind: "other", snapshot: convert(signed) },
      ...(fee ? [{ accountId: input.accountId, amount: -fee, economicKind: "fee" as const, snapshot: convert(-fee) }] : []),
    ] });
  sql.prepare("INSERT INTO order_payments VALUES (?,?,?,?)").run(posted.id, order.id, input.method, isRefund ? input.paymentId : null);
  sql.prepare("INSERT INTO order_settlement_terms VALUES (?,?)").run(posted.id, amount);
  return posted;
}

function orderReceipt(sql: Sqlite, order: Order, input: Input<"order_receipt">) {
  assertOpen(order);
  effectiveDay(order, input.date);
  const revision = latestRevision(sql, order.id);
  if (input.date < revision.business_date) throw new BusinessError("收款日期不能早于当前合同版本");
  const amount = positive(input.amount, currency(sql, order.currency).digits);
  const plan = planProgress(planAmounts(sql, revision.id), positions(sql, order.id));
  if (input.scheduleId && !plan.some((row) => row.id === input.scheduleId && row.remaining > 0n)) throw new BusinessError("请选择仍有待收余额的分期");
  const posted = postSettlement(sql, order, input, amount);
  const apply = input.scheduleId ? [...plan.filter((row) => row.id === input.scheduleId), ...plan.filter((row) => row.id !== input.scheduleId)] : plan;
  let left = amount;
  for (const row of apply) {
    if (left === 0n) break;
    const portion = left < row.remaining ? left : row.remaining;
    addAllocation(sql, posted.id, posted.id, null, row.id, portion);
    left -= portion;
  }
  addAllocation(sql, posted.id, posted.id, null, null, left);
  return { ...posted, href: `/orders/${order.id}#payment-${posted.id}` };
}

function orderRefund(sql: Sqlite, order: Order, input: Input<"order_refund">) {
  effectiveDay(order, input.date);
  const original = sql.prepare<[string, string], { business_date: string }>(`
    SELECT t.business_date FROM order_payments p JOIN transactions t ON t.id=p.transaction_id
    WHERE p.transaction_id=? AND p.order_id=? AND p.original_payment_id IS NULL
  `).get(input.paymentId, order.id);
  if (!original || input.date < original.business_date || input.date < latestRevision(sql, order.id).business_date) {
    throw new BusinessError("退款日期不能早于原收款或当前合同版本");
  }
  const available = positions(sql, order.id).filter((row) => row.receiptId === input.paymentId).reverse();
  const split = [...available.filter((row) => !row.scheduleId), ...available.filter((row) => row.scheduleId)];
  const amount = positive(input.amount, currency(sql, order.currency).digits);
  if (amount > split.reduce((sum, row) => sum + row.amount, 0n)) throw new BusinessError("退款超过原收款可退余额");
  const posted = postSettlement(sql, order, input, amount);
  let left = amount;
  for (const row of split) {
    if (left === 0n) break;
    const portion = left < row.amount ? left : row.amount;
    addAllocation(sql, input.paymentId, posted.id, null, row.scheduleId, -portion);
    left -= portion;
  }
  return { ...posted, href: `/orders/${order.id}#payment-${posted.id}` };
}

function delivery(sql: Sqlite, order: Order, input: Input<"deliver_order">) {
  assertOpen(order);
  effectiveDay(order, input.date);
  if (order.status === "delivered" || order.status === "completed") throw new BusinessError("该订单已记录最终交付");
  const later = sql.prepare("SELECT 1 FROM order_deliveries WHERE order_id=? AND business_date>?").get(order.id, input.date);
  if (later) throw new BusinessError("交付日期不能早于上一条交付记录");
  sql.prepare("INSERT INTO order_deliveries (id,order_id,business_date,detail,is_final) VALUES (?,?,?,?,?)")
    .run(randomUUID(), order.id, input.date, input.note, input.final ? 1 : 0);
  if (input.final) sql.prepare("UPDATE orders SET status='delivered' WHERE id=?").run(order.id);
  return result(order);
}

type Cost = CostSource & { business_date: string; kind: "pcb" | "smt" | "logistics" | "other"; detail: string };

function costPaid(sql: Sqlite, id: string) {
  return sql.prepare<[string], { amount: bigint }>(`SELECT CASE t.kind WHEN 'reversal' THEN -t.original_minor ELSE t.original_minor END AS amount
    FROM project_cost_payments p JOIN transactions t ON t.id=p.transaction_id WHERE p.cost_id=?`).all(id).reduce((sum, row) => sum + row.amount, 0n);
}

function payCost(sql: Sqlite, order: Order, input: Input<"project_cost_pay">) {
  effectiveDay(order, input.date);
  const cost = sql.prepare<[string, string], Cost>("SELECT * FROM project_costs WHERE id=? AND order_id=?").get(input.costId, order.id);
  if (!cost || input.date < cost.business_date) throw new BusinessError("付款日期不能早于该费用发生日期");
  if (cost.inventory_issue_id) throw new BusinessError("库存领料已转入材料成本，请通过采购单办理供应商结算");
  const amount = positive(input.amount);
  if (amount > cost.amount_minor - costPaid(sql, cost.id)) throw new BusinessError("付款不能超过待付金额");
  const posted = post(sql, { kind: "other_out", date: input.date, amount, note: input.note,
    entries: [{ accountId: input.accountId, amount: -amount, economicKind: "other" }] });
  sql.prepare("INSERT INTO project_cost_payments VALUES (?,?)").run(posted.id, cost.id);
  return { ...posted, href: `/orders/${order.id}#costs` };
}

function addCost(sql: Sqlite, order: Order, input: Input<"project_cost">) {
  assertOpen(order);
  effectiveDay(order, input.date);
  const id = randomUUID();
  const amount = positive(input.amount);
  sql.prepare("INSERT INTO project_costs (id,order_id,business_date,kind,amount_minor,detail) VALUES (?,?,?,?,?,?)").run(id, order.id, input.date, input.kind, amount, input.note);
  if (input.accountId) payCost(sql, order, { type: "project_cost_pay", id: order.id, costId: id, date: input.date, accountId: input.accountId, amount: input.amount, note: input.note });
  return { id, label: "项目费用", href: `/orders/${order.id}#costs` };
}

function reverseCostPayment(sql: Sqlite, order: Order, input: Input<"project_cost_reverse">) {
  effectiveDay(order, input.date);
  const original = sql.prepare<[string, string], { id: string; cost_id: string; business_date: string; original_minor: bigint; kind: string; account_id: string }>(`
    SELECT t.id,p.cost_id,t.business_date,t.original_minor,t.kind,e.account_id FROM project_cost_payments p
    JOIN project_costs c ON c.id=p.cost_id JOIN transactions t ON t.id=p.transaction_id
    JOIN transaction_entries e ON e.transaction_id=t.id WHERE t.id=? AND c.order_id=?
  `).get(input.paymentId, order.id);
  if (!original || original.kind === "reversal" || input.date < original.business_date) throw new BusinessError("请选择可冲销的原付款和有效日期");
  if (sql.prepare("SELECT 1 FROM transactions WHERE original_id=?").get(original.id)) throw new BusinessError("该付款已冲销");
  const posted = post(sql, { kind: "reversal", date: input.date, amount: original.original_minor, note: input.note, original: original.id,
    entries: [{ accountId: original.account_id, amount: original.original_minor, economicKind: "other" }] });
  sql.prepare("INSERT INTO project_cost_payments VALUES (?,?)").run(posted.id, original.cost_id);
  return { ...posted, href: `/orders/${order.id}#costs` };
}

export function runOrderCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = orderCommand.parse(raw);
  return runCommand(sql, key, input, () => {
    if (input.type === "new_customer" || input.type === "edit_customer" || input.type === "customer_status") return customerCommand(sql, input);
    if (input.type === "create_order") return createOrder(sql, input);
    const order = getOrder(sql, input.id);
    switch (input.type) {
      case "order_status": return updateStatus(sql, order, input);
      case "amend_order": return amendOrder(sql, order, input);
      case "deliver_order": return delivery(sql, order, input);
      case "order_receipt": return orderReceipt(sql, order, input);
      case "order_refund": return orderRefund(sql, order, input);
      case "project_cost": return addCost(sql, order, input);
      case "project_cost_pay": return payCost(sql, order, input);
      case "project_cost_reverse": return reverseCostPayment(sql, order, input);
      case "project_estimate": {
        assertOpen(order);
        sql.prepare("UPDATE orders SET estimated_remaining_minor=? WHERE id=?").run(input.amount ? parseMoney(input.amount) : null, order.id);
        return result(order);
      }
    }
  });
}

function contractPosition(sql: Sqlite, order: Order, date?: string) {
  const revision = latestRevision(sql, order.id, date);
  const current = positions(sql, order.id, date);
  const plan = planProgress(planAmounts(sql, revision.id), current);
  const received = current.reduce((sum, row) => sum + row.amount, 0n);
  const excess = current.filter((row) => !row.scheduleId).reduce((sum, row) => sum + row.amount, 0n);
  const outstanding = order.confirmed_date ? plan.reduce((sum, row) => sum + row.remaining, 0n) : 0n;
  return { ...order, digits: currency(sql, order.currency).digits, revision, plan, received, outstanding, excess };
}

function summary(sql: Sqlite, order: Order) {
  const position = contractPosition(sql, order);
  const { excess, received, outstanding } = position;
  const refunded = Boolean(sql.prepare("SELECT 1 FROM order_payments WHERE order_id=? AND original_payment_id IS NOT NULL LIMIT 1").get(order.id));
  const collection = excess > 0n ? "超额收款" : received > 0n ? (outstanding === 0n ? "已结清" : "部分收款") : (refunded ? "已退款" : "未收款");
  return { ...position, collection };
}

export function listOrders(sql: Sqlite, customerId?: string) {
  const query = `${orderSelect} WHERE (? IS NULL OR o.customer_id=?) ORDER BY o.business_date DESC,o.number DESC`;
  return sql.prepare<[string | null, string | null], Order>(query).all(customerId || null, customerId || null).map((order) => summary(sql, order));
}

export type Payment = { id: string; number: string; date: string; created_at: string; amount: bigint; originalAmount: bigint; originalCurrency: string; accountCurrency: string; accountAmount: bigint;
  rate: string; fee: bigint; netBase: bigint; note: string; account: string; method: keyof typeof import("../domain/orders").paymentMethods; original: string | null };

export function orderDetails(sql: Sqlite, id: string) {
  const order = getOrder(sql, id);
  const base = summary(sql, order);
  const current = positions(sql, id);
  const payments = sql.prepare<[string], Payment>(`
    SELECT t.id,t.number,t.business_date AS date,t.created_at,COALESCE(st.order_minor,t.original_minor) AS amount,
      t.original_minor AS originalAmount,t.original_currency AS originalCurrency,e.currency AS accountCurrency,abs(e.amount_minor) AS accountAmount,
      e.rate,COALESCE(-f.amount_minor,0) AS fee,e.base_amount_minor+COALESCE(f.base_amount_minor,0) AS netBase,t.note,a.name AS account,
      p.method,p.original_payment_id AS original FROM order_payments p JOIN transactions t ON t.id=p.transaction_id
    JOIN transaction_entries e ON e.transaction_id=t.id AND e.line_no=1 JOIN accounts a ON a.id=e.account_id
    LEFT JOIN order_settlement_terms st ON st.transaction_id=t.id
    LEFT JOIN transaction_entries f ON f.transaction_id=t.id AND f.economic_kind='fee'
    WHERE p.order_id=? ORDER BY t.business_date DESC,t.seq DESC
  `).all(id).map((p) => ({ ...p, refundable: p.original ? 0n : current.filter((row) => row.receiptId === p.id).reduce((sum, row) => sum + row.amount, 0n) }));
  const costs = sql.prepare<[string], Cost>("SELECT * FROM project_costs WHERE order_id=? ORDER BY business_date DESC,rowid DESC").all(id)
    .map((row) => ({ ...row, amount_minor: netCost(sql,row), paid: row.inventory_issue_id ? 0n : costPaid(sql, row.id) }));
  const costPayments = sql.prepare<[string], { id: string; cost_id: string; number: string; date: string; kind: string; amount: bigint; corrected: bigint }>(`
    SELECT t.id,p.cost_id,t.number,t.business_date AS date,t.kind,t.original_minor AS amount,
      EXISTS(SELECT 1 FROM transactions rev WHERE rev.original_id=t.id) AS corrected
    FROM project_cost_payments p JOIN project_costs c ON c.id=p.cost_id JOIN transactions t ON t.id=p.transaction_id
    WHERE c.order_id=? ORDER BY t.business_date DESC,t.seq DESC
  `).all(id);
  const occurred = costs.reduce((sum, row) => sum + row.amount_minor, 0n);
  const paid = costs.reduce((sum, row) => sum + row.paid, 0n);
  const direct = costs.filter((row) => !row.inventory_issue_id).reduce((sum,row) => sum + row.amount_minor,0n);
  const purchasesPaid = sql.prepare<[string], { amount: bigint }>(`SELECT CASE pp.kind WHEN 'payment' THEN t.original_minor ELSE -t.original_minor END AS amount
    FROM purchase_payments pp JOIN purchase_orders po ON po.id=pp.purchase_id JOIN transactions t ON t.id=pp.transaction_id WHERE po.order_id=?`)
    .all(id).reduce((sum,row) => sum + row.amount,0n);
  return { ...base, payments, costs, costPayments, occurred, direct, paid, purchasesPaid, projectCash: payments.reduce((sum, payment) => sum + payment.netBase, 0n) - paid - purchasesPaid, recognition: recognitionForOrder(sql, id),
    items: itemRows(sql, base.revision.id),
    revisions: sql.prepare<[string], Revision>("SELECT * FROM order_revisions WHERE order_id=? ORDER BY seq DESC").all(id),
    deliveries: sql.prepare<[string], { id: string; business_date: string; detail: string; is_final: bigint }>(
      "SELECT id,business_date,detail,is_final FROM order_deliveries WHERE order_id=? ORDER BY business_date,rowid").all(id),
  };
}

export function receivables(sql: Sqlite, date = today(), customerId = "") {
  const orders = sql.prepare<[string, string, string], Order>(`${orderSelect}
    WHERE o.confirmed_date<=? AND (?='' OR o.customer_id=?) ORDER BY o.business_date DESC,o.number DESC
  `).all(date, customerId, customerId);
  return orders.flatMap((order) => planProgress(planAmounts(sql, latestRevision(sql, order.id, date).id), positions(sql, order.id, date))
    .filter((row) => row.remaining > 0n)
    .map((row) => ({ ...row, order: order.number, orderId: order.id, customer: order.customer, currency: order.currency, digits: currency(sql, order.currency).digits,
      bucket: !row.due_date ? "undated" : row.due_date < date ? "late" : row.due_date === date ? "today" : "upcoming" })));
}


export function customerStatement(sql: Sqlite, customerId: string, date: string) {
  checkBusinessDate(date);
  const customer = sql.prepare<[string], { name: string }>(`
    SELECT c.name FROM contacts c JOIN contact_roles r ON r.contact_id=c.id
    WHERE c.id=? AND r.role='customer'
  `).get(customerId);
  if (!customer) throw new BusinessError("找不到客户档案");

  const orders = sql.prepare<[string, string], Order>(`${orderSelect}
    WHERE o.customer_id=? AND o.confirmed_date<=? ORDER BY o.business_date,o.number
  `).all(customerId, date).map((order) => contractPosition(sql, order, date));
  const movements = sql.prepare<[string, string, string], {
    order: string; number: string; date: string; refundOf: string | null; amount: bigint; currency: string; digits: bigint;
    originalAmount: bigint; originalCurrency: string; originalDigits: bigint;
  }>(`
    SELECT o.number AS "order",t.number,t.business_date AS date,origin.number AS refundOf,
      COALESCE(st.order_minor,t.original_minor) AS amount,o.currency,oc.minor_digits AS digits,
      t.original_minor AS originalAmount,t.original_currency AS originalCurrency,pc.minor_digits AS originalDigits
    FROM orders o JOIN order_payments p ON p.order_id=o.id JOIN transactions t ON t.id=p.transaction_id
    JOIN currencies oc ON oc.code=o.currency JOIN currencies pc ON pc.code=t.original_currency
    LEFT JOIN transactions origin ON origin.id=p.original_payment_id
    LEFT JOIN order_settlement_terms st ON st.transaction_id=t.id
    WHERE o.customer_id=? AND o.confirmed_date<=? AND t.business_date<=? ORDER BY t.business_date,t.seq
  `).all(customerId, date, date);
  return { customer: customer.name, orders, movements };
}
