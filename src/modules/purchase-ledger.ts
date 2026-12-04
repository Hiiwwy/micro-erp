import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sqlite } from "../db/database";
import { BusinessError, checkBusinessDate, checkCalendarDate, MAX_MINOR, parseMoney, today } from "../domain/money";
import { parseQuantity, parseUnitPrice, proportional, purchaseLineValue, quantityInput, unitPriceInput } from "../domain/quantity";
import { runCommand } from "./commands";
import { post } from "./funds";
import { material, postStock } from "./inventory";
import { listPurchases, originalUnitPrice, purchaseItems, type Purchase, type PurchaseItem } from "./procurement";

const id = z.uuid();
const amount = z.string().trim().min(1).max(20);
const day = z.string().max(10);
const base = z.object({ id, date: day, note: z.string().trim().max(500) });
const command = z.discriminatedUnion("type", [
  base.extend({ type: z.literal("confirm_purchase"), due: day, links: z.array(z.object({ itemId: id, materialId: id, extra: amount.or(z.literal("")) })).min(1).max(40) }),
  base.extend({ type: z.literal("cancel_purchase") }),
  base.extend({ type: z.literal("purchase_receive"), itemId: id, quantity: quantityInput, stockNow: z.boolean() }),
  base.extend({ type: z.literal("purchase_stock"), receiptId: id, quantity: quantityInput }),
  base.extend({ type: z.literal("purchase_return"), receiptId: id, quantity: quantityInput }),
  base.extend({ type: z.literal("purchase_credit"), movementId: id, amount }),
  base.extend({ type: z.literal("purchase_price"), itemId: id, amount: unitPriceInput }),
  base.extend({ type: z.literal("purchase_pay"), accountId: id, amount }),
  base.extend({ type: z.literal("purchase_refund"), accountId: id, originalId: id, amount }),
  base.extend({ type: z.literal("purchase_reverse"), originalId: id }),
]);
type Command = z.infer<typeof command>;
type Input<T extends Command["type"]> = Extract<Command, { type: T }>;
type Receipt = { id: string; item_id: string; business_date: string; quantity_micro: bigint; amount_minor: bigint; note: string };
type Price = { id: string; business_date: string; unit_price_micro: string; open_delta_minor: bigint; received_delta_minor: bigint; variance_minor: bigint; note: string };
type Amount = { amount: bigint };
const sum = (rows: Amount[]) => rows.reduce((total, row) => total + row.amount, 0n);
const nonnegative = (value: bigint) => value > 0n ? value : 0n;
const min = (a: bigint, b: bigint) => a < b ? a : b;

function receipts(sql: Sqlite, item: string, date = today()) {
  return sql.prepare<[string, string], Receipt>("SELECT * FROM purchase_receipts WHERE item_id=? AND business_date<=? ORDER BY business_date,seq").all(item,date);
}

function prices(sql: Sqlite, item: string, date = today()) {
  return sql.prepare<[string, string], Price>("SELECT * FROM purchase_price_changes WHERE item_id=? AND business_date<=? ORDER BY business_date,seq").all(item,date);
}

function receiptPosition(sql: Sqlite, receipt: Receipt) {
  const movements = sql.prepare<[string], { kind: string; quantity_micro: bigint; value_minor: bigint }>(`SELECT kind,quantity_micro,value_minor
    FROM inventory_movements WHERE receipt_id=?`).all(receipt.id);
  const stocked = movements.filter((row) => row.kind === "purchase_in");
  const returned = -movements.filter((row) => row.kind === "supplier_return").reduce((n,row) => n + row.quantity_micro,0n);
  const stockQuantity = stocked.reduce((n,row) => n + row.quantity_micro,0n);
  const stockValue = stocked.reduce((n,row) => n + row.value_minor,0n);
  const adjusted = sum(sql.prepare<[string], Amount>("SELECT amount_minor AS amount FROM purchase_receipt_adjustments WHERE receipt_id=?").all(receipt.id));
  return { ...receipt, stockQuantity, returned, pendingQuantity: receipt.quantity_micro-stockQuantity, pendingValue: receipt.amount_minor+adjusted-stockValue };
}

function itemPosition(sql: Sqlite, item: PurchaseItem, date = today()) {
  const received = receipts(sql,item.id,date);
  const changes = prices(sql,item.id,date);
  const extras = sql.prepare<[string], Amount>("SELECT amount_minor AS amount FROM purchase_item_extras WHERE item_id=?").get(item.id)?.amount || 0n;
  const accepted = received.reduce((n,row) => n + row.quantity_micro,0n);
  const base = received.reduce((n,row) => n + row.amount_minor,0n);
  const openDelta = changes.reduce((n,row) => n + row.open_delta_minor,0n);
  const acceptedDelta = changes.reduce((n,row) => n + row.received_delta_minor,0n);
  return { accepted, base, openQuantity: item.quantity_micro-accepted, openValue: item.line_minor+extras+openDelta-base,
    openDelta, acceptedDelta, unit: changes.length ? BigInt(changes.at(-1)!.unit_price_micro) : originalUnitPrice(item), received, changes };
}

function paymentRows(sql: Sqlite, id: string, date: string) {
  return sql.prepare<[string, string], { id: string; number: string; business_date: string; note: string; amount: bigint;
    kind: "payment" | "refund" | "reversal"; original_id: string | null; account_id: string; account: string }>(`
    SELECT t.id,t.number,t.business_date,t.note,t.original_minor AS amount,p.kind,p.original_id,a.id AS account_id,a.name AS account
    FROM purchase_payments p JOIN transactions t ON t.id=p.transaction_id JOIN transaction_entries e ON e.transaction_id=t.id AND e.line_no=1
    JOIN accounts a ON a.id=e.account_id WHERE p.purchase_id=? AND t.business_date<=? ORDER BY t.business_date DESC,t.seq DESC`).all(id,date);
}

function returnRows(sql: Sqlite, id: string, date: string) {
  return sql.prepare<[string, string, string], { id: string; business_date: string; quantity_micro: bigint; value_minor: bigint; description: string;
    note: string; credit: bigint | null; refund_credit: bigint | null; variance: bigint | null }>(`
    SELECT m.id,m.business_date,-m.quantity_micro AS quantity_micro,-m.value_minor AS value_minor,i.description,m.note,
      c.amount_minor AS credit,c.refundable_minor AS refund_credit,c.variance_minor AS variance
    FROM inventory_movements m JOIN purchase_receipts r ON r.id=m.receipt_id JOIN purchase_items i ON i.id=r.item_id
    LEFT JOIN purchase_credit_notes c ON c.movement_id=m.id AND c.business_date<=?
    WHERE i.purchase_id=? AND m.business_date<=? AND m.kind='supplier_return' ORDER BY m.business_date DESC,m.seq DESC
  `).all(date,id,date);
}

export function purchaseFinancials(sql: Sqlite, purchase: Purchase, date = today()) {
  const items = purchaseItems(sql,purchase.id).map((item) => ({ ...item, ...itemPosition(sql,item,date) }));
  const returns = returnRows(sql,purchase.id,date);
  const paid = paymentRows(sql,purchase.id,date);
  const appliedPayments = paid.reduce((n,row) => n + (row.kind === "payment" ? row.amount : -row.amount),0n);
  const refunds = paid.filter((row) => row.kind === "refund").reduce((n,row) => n + row.amount,0n);
  const credits = returns.reduce((n,row) => n + (row.credit || 0n),0n);
  const refundCredits = returns.reduce((n,row) => n + (row.refund_credit || 0n),0n);
  const active = purchase.confirmed_date && purchase.confirmed_date <= date && (!purchase.cancelled_date || date < purchase.cancelled_date);
  const commitment = active ? purchase.total_minor + items.reduce((n,row) => n + row.openDelta + row.acceptedDelta,0n) - credits : 0n;
  const accrued = active ? items.reduce((n,row) => n + row.base + row.acceptedDelta,0n) - credits : 0n;
  const overpaid = nonnegative(appliedPayments-commitment);
  const credited = nonnegative(refundCredits-refunds);
  const toRefund = min(appliedPayments, overpaid > credited ? overpaid : credited);
  const settled = appliedPayments - toRefund;
  return { items, returns, paid, appliedPayments, commitment, accrued, toRefund,
    advance: nonnegative(settled-accrued), payable: nonnegative(accrued-settled), outstanding: nonnegative(commitment-settled),
    returnedValue: returns.filter((row) => row.credit === null).reduce((n,row) => n + row.value_minor,0n),
    variance: items.reduce((n,row) => n + row.changes.reduce((v,c) => v+c.variance_minor,0n),0n)
      + returns.reduce((n,row) => n + (row.variance || 0n),0n) };
}

export function purchaseDetails(sql: Sqlite, purchase: Purchase) {
  const financial = purchaseFinancials(sql,purchase);
  const items = financial.items.map((item) => ({ ...item, details: item.received.map((receipt) => receiptPosition(sql,receipt)) }));
  const arrival = items.every((item) => !item.accepted) ? "待验收" : items.every((item) => !item.openQuantity) ? "全部验收" : "部分验收";
  const settlement = financial.toRefund > 0n ? "待退款" : financial.appliedPayments === 0n && financial.outstanding > 0n ? "未付款"
    : financial.outstanding > 0n ? "部分付款" : "已结清";
  return { ...financial, items, arrival, settlement };
}

function withinPurchase(sql: Sqlite, id: string) {
  const purchase = listPurchases(sql).find((row) => row.id === id);
  if (!purchase) throw new BusinessError("找不到采购单");
  return purchase;
}

function itemFor(sql: Sqlite, purchase: Purchase, id: string) {
  const row = purchaseItems(sql,purchase.id).find((item) => item.id === id);
  if (!row?.material_id) throw new BusinessError("请选择该采购单已关联物料的采购明细");
  return row as PurchaseItem & { material_id: string };
}

function receiptFor(sql: Sqlite, purchase: Purchase, id: string) {
  const receipt = sql.prepare<[string], Receipt>("SELECT * FROM purchase_receipts WHERE id=?").get(id);
  if (!receipt) throw new BusinessError("找不到收货记录");
  return { receipt, item: itemFor(sql,purchase,receipt.item_id) };
}

function confirm(sql: Sqlite, purchase: Purchase, input: Input<"confirm_purchase">) {
  if (purchase.status !== "draft") throw new BusinessError("只能确认采购草稿");
  if (!sql.prepare("SELECT 1 FROM contact_roles WHERE contact_id=? AND role='supplier' AND archived=0").get(purchase.supplier_id)) throw new BusinessError("请启用该供应商后确认采购");
  if (input.due) checkCalendarDate(input.due);
  const rows = purchaseItems(sql,purchase.id);
  const links = new Map(input.links.map((row) => [row.itemId,row]));
  if (links.size !== rows.length || input.links.length !== rows.length) throw new BusinessError("请为每条采购明细关联物料");
  const extra = purchase.freight_minor+purchase.extra_minor;
  const goods = rows.reduce((n,row) => n+row.line_minor,0n);
  let allocated = 0n;
  let cumulative = 0n;
  for (const row of rows) {
    const link = links.get(row.id);
    if (!link) throw new BusinessError("存在缺少物料的采购明细");
    const stock = material(sql,link.materialId);
    if (stock.archived || stock.unit !== row.unit_label || row.quantity_micro % (10n ** (6n-stock.quantity_digits)) !== 0n) {
      throw new BusinessError(`采购行「${row.description}」与物料状态、计量单位或精度不一致`);
    }
    cumulative += row.line_minor;
    const share = goods ? proportional(extra,cumulative,goods)-allocated : parseMoney(link.extra || "0");
    allocated += share;
    sql.prepare("UPDATE purchase_items SET material_id=? WHERE id=?").run(stock.id,row.id);
    sql.prepare("INSERT INTO purchase_item_extras VALUES (?,?)").run(row.id,share);
  }
  if (allocated !== extra) throw new BusinessError("零货值采购需手工分配附加费，合计须等于运费和其他费用");
  sql.prepare("UPDATE purchase_orders SET status='confirmed',confirmed_date=?,due_date=? WHERE id=?").run(input.date,input.due,purchase.id);
}

function requireItemDay(sql: Sqlite, id: string, date: string) {
  if (sql.prepare(`SELECT 1 FROM purchase_receipts WHERE item_id=? AND business_date>? UNION ALL
    SELECT 1 FROM purchase_price_changes WHERE item_id=? AND business_date>? LIMIT 1`).get(id,date,id,date)) {
    throw new BusinessError("业务日期不能早于该采购明细最后一次收货或调价");
  }
}

function itemQuantity(sql: Sqlite, item: PurchaseItem & { material_id: string }, value: string) {
  const result = parseQuantity(value,Number(material(sql,item.material_id).quantity_digits));
  if (!result) throw new BusinessError("业务数量须大于零");
  return result;
}

function putAway(sql: Sqlite, item: PurchaseItem & { material_id: string }, receipt: Receipt, date: string, quantity: bigint, note: string) {
  const position = receiptPosition(sql,receipt);
  if (date < receipt.business_date || quantity > position.pendingQuantity) throw new BusinessError("入库超过该次验收尚未入库的数量，或日期早于验收");
  requireItemDay(sql,item.id,date);
  return postStock(sql,{ id: item.material_id,date,kind: "purchase_in",quantity,value: proportional(position.pendingValue,quantity,position.pendingQuantity),receiptId: receipt.id,note });
}

function receive(sql: Sqlite, purchase: Purchase, input: Input<"purchase_receive">) {
  const item = itemFor(sql,purchase,input.itemId);
  requireItemDay(sql,item.id,input.date);
  const value = itemPosition(sql,item);
  const quantity = itemQuantity(sql,item,input.quantity);
  if (quantity > value.openQuantity) throw new BusinessError("验收数量超过采购明细尚未收货的数量");
  const id = randomUUID();
  const cost = proportional(value.openValue,quantity,value.openQuantity);
  sql.prepare("INSERT INTO purchase_receipts (id,item_id,business_date,quantity_micro,amount_minor,note) VALUES (?,?,?,?,?,?)")
    .run(id,item.id,input.date,quantity,cost,input.note);
  if (input.stockNow) putAway(sql,item,{ id,item_id: item.id,business_date: input.date,quantity_micro: quantity,amount_minor: cost,note: input.note },input.date,quantity,input.note);
  return id;
}

function priceChange(sql: Sqlite, purchase: Purchase, input: Input<"purchase_price">) {
  const item = itemFor(sql,purchase,input.itemId);
  requireItemDay(sql,item.id,input.date);
  if (sql.prepare(`SELECT 1 FROM inventory_movements m JOIN purchase_receipts r ON r.id=m.receipt_id
    WHERE r.item_id=? AND m.business_date>?`).get(item.id,input.date)) throw new BusinessError("调价日期不能早于该明细已有的入库或退货");
  const current = itemPosition(sql,item);
  const unit = parseUnitPrice(input.amount);
  if (unit === current.unit) throw new BusinessError("新单价和当前单价相同");
  const delta = purchaseLineValue(unit,item.quantity_micro) - purchaseLineValue(current.unit,item.quantity_micro);
  let open = proportional(delta,current.openQuantity,item.quantity_micro);
  if (open < -current.openValue) open = -current.openValue;
  const accepted = delta-open;
  const waiting = current.received.map((row) => receiptPosition(sql,row)).filter((row) => row.pendingQuantity > 0n);
  const waitingQuantity = waiting.reduce((n,row) => n+row.pendingQuantity,0n);
  const waitingValue = waiting.reduce((n,row) => n+row.pendingValue,0n);
  let deltaWaiting = current.accepted ? proportional(accepted,waitingQuantity,current.accepted) : 0n;
  if (deltaWaiting < -waitingValue) deltaWaiting = -waitingValue;
  const weight = deltaWaiting < 0n ? waitingValue : waitingQuantity;
  const previous = purchaseFinancials(sql,purchase);
  if (previous.commitment+delta < 0n || previous.commitment+delta > MAX_MINOR || previous.accrued+accepted < 0n) throw new BusinessError("调价后采购金额或应付价值无效");
  const id = randomUUID();
  sql.prepare(`INSERT INTO purchase_price_changes (id,item_id,business_date,unit_price_micro,open_delta_minor,received_delta_minor,variance_minor,note)
    VALUES (?,?,?,?,?,?,?,?)`).run(id,item.id,input.date,unit.toString(),open,accepted,accepted-deltaWaiting,input.note);
  let cumulative = 0n;
  let allocated = 0n;
  if (deltaWaiting) for (const row of waiting) {
    cumulative += deltaWaiting < 0n ? row.pendingValue : row.pendingQuantity;
    const share = proportional(deltaWaiting,cumulative,weight)-allocated;
    if (share) sql.prepare("INSERT INTO purchase_receipt_adjustments VALUES (?,?,?)").run(id,row.id,share);
    allocated += share;
  }
  return id;
}

function returnPurchase(sql: Sqlite, purchase: Purchase, input: Input<"purchase_return">) {
  const { receipt,item } = receiptFor(sql,purchase,input.receiptId);
  const quantity = itemQuantity(sql,item,input.quantity);
  const position = receiptPosition(sql,receipt);
  if (input.date < receipt.business_date || quantity > position.stockQuantity-position.returned) throw new BusinessError("退货超过该批次实际入库且未退回数量");
  return postStock(sql,{ id: item.material_id,date: input.date,kind: "supplier_return",quantity: -quantity,receiptId: receipt.id,note: input.note }).id;
}

function approveCredit(sql: Sqlite, purchase: Purchase, input: Input<"purchase_credit">) {
  const position = purchaseFinancials(sql,purchase,input.date);
  const movement = position.returns.find((row) => row.id === input.movementId);
  if (!movement || movement.credit !== null) throw new BusinessError("请选择尚未确认供应商贷项的退货");
  const value = parseMoney(input.amount);
  const now = purchaseFinancials(sql,purchase);
  if (value > position.accrued || value > now.accrued || value > now.commitment) throw new BusinessError("供应商贷项超过已发生采购金额");
  const refundable = min(nonnegative(value-position.payable),position.appliedPayments-position.toRefund);
  const id = randomUUID();
  sql.prepare("INSERT INTO purchase_credit_notes VALUES (?,?,?,?,?,?,?)").run(id,movement.id,input.date,value,refundable,movement.value_minor-value,input.note);
  return id;
}

function settle(sql: Sqlite, purchase: Purchase, input: Input<"purchase_pay"> | Input<"purchase_refund"> | Input<"purchase_reverse">) {
  const now = purchaseFinancials(sql,purchase);
  const kind = input.type === "purchase_pay" ? "payment" : input.type === "purchase_refund" ? "refund" : "reversal";
  const referenced = "originalId" in input ? now.paid.find((row) => row.id === input.originalId && row.kind === "payment") : undefined;
  if (kind !== "payment" && (!referenced || referenced.business_date > input.date)) throw new BusinessError("请选择有效原付款，业务日期不能早于原付款");
  const available = referenced ? referenced.amount - now.paid.filter((row) => row.original_id === referenced.id).reduce((n,row) => n+row.amount,0n) : 0n;
  const value = "amount" in input ? parseMoney(input.amount) : referenced!.amount;
  if (!value) throw new BusinessError("金额须大于零");
  if (kind === "payment" && (purchase.status !== "confirmed" || value > now.outstanding)) throw new BusinessError("付款超过采购未付承诺余额");
  if (kind === "refund" && (value > available || value > purchaseFinancials(sql,purchase,input.date).toRefund || value > now.toRefund)) {
    throw new BusinessError("退款超过该原付款可退余额或已形成的供应商待退款");
  }
  if (kind === "reversal" && (value !== available || now.toRefund > 0n)) throw new BusinessError("已退款或存在待退款的原付款不能直接冲销");
  const posted = post(sql,{ kind: kind === "payment" ? "other_out" : kind === "refund" ? "other_in" : "reversal", date: input.date,amount: value,note: input.note,
    original: kind === "reversal" ? referenced!.id : undefined,
    entries: [{ accountId: "accountId" in input ? input.accountId : referenced!.account_id,amount: kind === "payment" ? -value : value,economicKind: "other" }] });
  sql.prepare("INSERT INTO purchase_payments VALUES (?,?,?,?)").run(posted.id,purchase.id,kind,referenced?.id || null);
  return posted;
}

export function runPurchaseLedger(sql: Sqlite, key: string, raw: unknown) {
  const input = command.parse(raw);
  return runCommand(sql,key,input,() => {
    const purchase = withinPurchase(sql,input.id);
    checkBusinessDate(input.date);
    if (input.date < (purchase.confirmed_date || purchase.business_date)) throw new BusinessError("业务日期不能早于采购生效日期");
    if (input.type === "confirm_purchase") confirm(sql,purchase,input);
    else if (input.type === "cancel_purchase") {
      if (purchase.status === "cancelled" || purchaseFinancials(sql,purchase).items.some((row) => row.accepted > 0n)) throw new BusinessError("已有收货的采购需通过退货及供应商贷项处理");
      if (input.note.length < 2) throw new BusinessError("请填写取消原因");
      sql.prepare("UPDATE purchase_orders SET status='cancelled',cancelled_date=? WHERE id=?").run(input.date,purchase.id);
    } else if (input.type === "purchase_pay" || input.type === "purchase_refund" || input.type === "purchase_reverse") {
      if (!purchase.confirmed_date) throw new BusinessError("请先确认采购单");
      if (input.type !== "purchase_pay" && input.note.length < 2) throw new BusinessError("请填写退款或冲销原因");
      const posted = settle(sql,purchase,input);
      return { ...posted, href: `/purchases?id=${purchase.id}#settlements` };
    } else {
      if (purchase.status !== "confirmed") throw new BusinessError("请先确认采购单");
      if (!["purchase_receive","purchase_stock"].includes(input.type) && input.note.length < 2) throw new BusinessError("请填写业务说明");
      if (input.type === "purchase_receive") receive(sql,purchase,input);
      if (input.type === "purchase_stock") {
        const { receipt,item } = receiptFor(sql,purchase,input.receiptId);
        putAway(sql,item,receipt,input.date,itemQuantity(sql,item,input.quantity),input.note);
      }
      if (input.type === "purchase_return") returnPurchase(sql,purchase,input);
      if (input.type === "purchase_credit") approveCredit(sql,purchase,input);
      if (input.type === "purchase_price") priceChange(sql,purchase,input);
    }
    return { id: purchase.id, label: purchase.number, href: `/purchases?id=${purchase.id}` };
  });
}

export function payables(sql: Sqlite, date = today(), supplierId?: string) {
  return listPurchases(sql, supplierId).filter((row) => row.confirmed_date && row.confirmed_date <= date).map((row) => {
    const money = purchaseFinancials(sql, row, date);
    const bucket: "undated" | "overdue" | "today" | "upcoming" = !row.due_date ? "undated" : row.due_date < date ? "overdue" : row.due_date === date ? "today" : "upcoming";
    return { ...row, payable: money.payable, outstanding: money.outstanding, advance: money.advance, toRefund: money.toRefund, bucket };
  });
}
