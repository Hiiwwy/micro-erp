import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sqlite } from "../db/database";
import { BusinessError, checkBusinessDate, MAX_MINOR, parseMoney } from "../domain/money";
import { parseQuantity, proportional, quantityInput, quantityScale } from "../domain/quantity";
import { runCommand } from "./commands";
import { trimMaterialRecognition } from "./project-cost";

const id = z.uuid();
const field = z.string().trim().max(160);
const name = field.min(1);
const memo = z.string().trim().max(500);
export const materialFields = z.object({ id: id.or(z.literal("")), sku: name, name, unit: field.min(1).max(16), digits: z.enum(["0","1","2","3","4","5","6"]),
  safety: quantityInput, model: field, manufacturer: field, packaging: field, specs: memo, category: field, location: field,
  supplierId: id.or(z.literal("")), datasheet: z.string().max(300).refine((value) => !value || /^https?:\/\//i.test(value)), note: memo });
const dated = z.object({ id, date: z.string().max(10), note: memo.min(2) });
const commands = z.discriminatedUnion("type", [
  materialFields.extend({ type: z.literal("save_material") }),
  z.object({ type: z.literal("material_status"), id, archived: z.boolean() }),
  dated.extend({ type: z.literal("stock_count"), kind: z.enum(["opening","count","loss","adjust_in","adjust_out","value_in","value_out"]),
    quantity: quantityInput, amount: z.string().trim().max(20) }),
  dated.extend({ type: z.literal("reserve_stock"), orderId: id, quantity: quantityInput, release: z.boolean() }),
  dated.extend({ type: z.literal("issue_stock"), orderId: id, quantity: quantityInput }),
  dated.extend({ type: z.literal("return_stock"), original: id, quantity: quantityInput }),
]);
type Input = z.infer<typeof commands>;
type Material = { id: string; sku: string; name: string; unit: string; quantity_digits: bigint; safety_micro: bigint;
  model: string; manufacturer: string; package: string; specs: string; category: string; location: string; supplier_id: string | null; datasheet: string; note: string; archived: bigint };
type Kind = "opening" | "purchase_in" | "issue" | "return" | "supplier_return" | "count" | "loss" | "adjust";
type Movement = { id: string; material_id: string; business_date: string; kind: Kind; quantity_micro: bigint; value_minor: bigint;
  previous_quantity_micro: bigint; previous_value_minor: bigint; order_id: string | null; receipt_id: string | null; original_id: string | null; note: string };

export function material(sql: Sqlite, id: string) {
  const found = sql.prepare<[string], Material>("SELECT * FROM materials WHERE id=?").get(id);
  if (!found) throw new BusinessError("找不到物料");
  return found;
}

export function stockPosition(sql: Sqlite, id: string) {
  const totals = sql.prepare<[string], { quantity_micro: bigint; value_minor: bigint }>("SELECT quantity_micro,value_minor FROM inventory_movements WHERE material_id=?").all(id)
    .reduce((result, row) => ({ quantity: result.quantity + row.quantity_micro, value: result.value + row.value_minor }), { quantity: 0n, value: 0n });
  const reserved = reservations(sql, id).reduce((sum, item) => sum + item.quantity, 0n);
  return { ...totals, reserved, available: totals.quantity - reserved };
}

function reservations(sql: Sqlite, id: string) {
  const rows = sql.prepare<[string], { order_id: string; quantity_micro: bigint }>("SELECT order_id,quantity_micro FROM inventory_reservations WHERE material_id=?").all(id);
  const totals = new Map<string, bigint>();
  for (const row of rows) totals.set(row.order_id, (totals.get(row.order_id) || 0n) + row.quantity_micro);
  return [...totals].filter(([, quantity]) => quantity > 0n).map(([orderId, quantity]) => ({ orderId, quantity }));
}

export function listMaterials(sql: Sqlite) {
  return sql.prepare<[], Material>("SELECT * FROM materials ORDER BY archived,sku").all().map((row) => ({ ...row, ...stockPosition(sql, row.id) }));
}

export function materialHistory(sql: Sqlite, id: string) {
  const movements = sql.prepare<[string], Movement & { project: string | null }>(`SELECT m.*,o.number AS project FROM inventory_movements m
    LEFT JOIN orders o ON o.id=m.order_id WHERE m.material_id=? ORDER BY business_date DESC,seq DESC`).all(id);
  const reserved = reservations(sql, id).map((row) => ({ ...row, number: sql.prepare<[string], { number: string }>("SELECT number FROM orders WHERE id=?").get(row.orderId)!.number }));
  const counts = sql.prepare<[string], { id: string; business_date: string; before_micro: bigint; counted_micro: bigint; note: string }>(
    "SELECT * FROM inventory_counts WHERE material_id=? ORDER BY business_date DESC,rowid DESC",
  ).all(id);
  const reservationHistory = sql.prepare<[string], { id: string; business_date: string; project: string; order_id: string; quantity_micro: bigint; kind: string; note: string }>(`
    SELECT r.*,o.number AS project FROM inventory_reservations r JOIN orders o ON o.id=r.order_id
    WHERE r.material_id=? ORDER BY r.business_date DESC,r.seq DESC`).all(id);
  return { movements, reserved, counts, reservationHistory };
}

function changeDay(sql: Sqlite, id: string, date: string) {
  checkBusinessDate(date);
  if (sql.prepare(`SELECT 1 FROM inventory_movements WHERE material_id=? AND business_date>? UNION ALL
    SELECT 1 FROM inventory_reservations WHERE material_id=? AND business_date>? UNION ALL
    SELECT 1 FROM inventory_counts WHERE material_id=? AND business_date>? LIMIT 1`).get(id,date,id,date,id,date)) {
    throw new BusinessError("业务日期不能早于该物料最后一笔库存、盘点或预留记录");
  }
}

type Posting = { id: string; date: string; kind: Kind; quantity: bigint; value?: bigint; note: string; orderId?: string;
  receiptId?: string; original?: string; consume?: bigint };

export function postStock(sql: Sqlite, entry: Posting) {
  if (!sql.inTransaction) throw new Error("库存过账需要活动事务");
  const row = material(sql, entry.id);
  if (row.archived && entry.kind !== "return") throw new BusinessError("请先重新启用物料");
  changeDay(sql, row.id, entry.date);
  const current = stockPosition(sql, row.id);
  const quantity = current.quantity + entry.quantity;
  if (quantity < current.reserved - (entry.consume || 0n)) throw new BusinessError("可用库存不足，请先释放相关预留");
  if (quantity < 0n || quantity > MAX_MINOR) throw new BusinessError("库存数量超出可入账范围");
  const delta = entry.value ?? (entry.quantity < 0n ? -proportional(current.value, -entry.quantity, current.quantity) : 0n);
  const value = current.value + delta;
  if (value < 0n || value > MAX_MINOR || (quantity === 0n && value !== 0n)) throw new BusinessError("变动后库存价值无效，零库存价值应为零");
  if (!entry.quantity && !delta) throw new BusinessError("库存数量或价值没有发生变化");
  if (entry.quantity > 0n && delta < 0n || entry.quantity < 0n && delta > 0n) throw new BusinessError("库存数量与价值变动方向不一致");
  const id = randomUUID();
  sql.prepare(`INSERT INTO inventory_movements (id,material_id,business_date,kind,quantity_micro,value_minor,previous_quantity_micro,
    previous_value_minor,order_id,receipt_id,original_id,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, row.id, entry.date, entry.kind,
    entry.quantity, delta, current.quantity, current.value, entry.orderId || null, entry.receiptId || null, entry.original || null, entry.note);
  return { id, value: delta };
}

function recordReservation(sql: Sqlite, materialId: string, orderId: string, date: string, quantity: bigint, kind: "reserve" | "release" | "consume", note: string, movement?: string) {
  const id = randomUUID();
  sql.prepare(`INSERT INTO inventory_reservations (id,material_id,order_id,business_date,quantity_micro,kind,movement_id,note)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, materialId, orderId, date, quantity, kind, movement || null, note);
  return id;
}

function activeProject(sql: Sqlite, id: string, date: string) {
  const order = sql.prepare<[string], { confirmed_date: string | null; status: string }>("SELECT confirmed_date,status FROM orders WHERE id=?").get(id);
  if (!order?.confirmed_date || ["cancelled","completed"].includes(order.status) || date < order.confirmed_date) {
    throw new BusinessError("请选择在业务日期已生效、尚未完成或取消的项目");
  }
}

export function saveMaterial(sql: Sqlite, input: Extract<Input, { type: "save_material" }>) {
  const row = input.id ? material(sql, input.id) : null;
  const id = row?.id || randomUUID();
  if (sql.prepare("SELECT 1 FROM materials WHERE sku=? AND id<>?").get(input.sku,id)) throw new BusinessError("物料编号已存在");
  if (input.supplierId && !sql.prepare("SELECT 1 FROM contact_roles WHERE contact_id=? AND role='supplier'").get(input.supplierId)) throw new BusinessError("找不到供应商档案");
  if (row && (row.unit !== input.unit || row.quantity_digits !== BigInt(input.digits)) && sql.prepare(`SELECT 1 FROM inventory_movements WHERE material_id=?
    UNION ALL SELECT 1 FROM purchase_items WHERE material_id=? LIMIT 1`).get(id,id)) throw new BusinessError("有库存或采购历史的物料不能修改计量单位或数量精度");
  const safety = parseQuantity(input.safety, Number(input.digits));
  sql.prepare(`INSERT INTO materials (id,sku,name,unit,quantity_digits,safety_micro,model,manufacturer,package,specs,category,location,supplier_id,datasheet,note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,name=excluded.name,unit=excluded.unit,
    quantity_digits=excluded.quantity_digits,safety_micro=excluded.safety_micro,model=excluded.model,manufacturer=excluded.manufacturer,
    package=excluded.package,specs=excluded.specs,category=excluded.category,location=excluded.location,supplier_id=excluded.supplier_id,
    datasheet=excluded.datasheet,note=excluded.note`).run(id,input.sku,input.name,input.unit,Number(input.digits),safety,input.model,input.manufacturer,
    input.packaging,input.specs,input.category,input.location,input.supplierId || null,input.datasheet,input.note);
  return { id, label: input.sku, href: `/inventory?id=${id}` };
}

function stockCount(sql: Sqlite, row: Material, input: Extract<Input, { type: "stock_count" }>, quantity: bigint) {
  if (row.archived) throw new BusinessError("请先重新启用物料");
  const current = stockPosition(sql, row.id);
  if (input.kind === "opening" && sql.prepare("SELECT 1 FROM inventory_movements WHERE material_id=?").get(row.id)) throw new BusinessError("已有库存变动，请使用盘点或调整");
  if (input.kind === "value_in" || input.kind === "value_out") {
    if (quantity !== 0n || current.quantity === 0n || !input.amount) throw new BusinessError("仅调整价值时数量须填 0，且必须有在库物料和调整金额");
    return postStock(sql, { ...input, kind: "adjust", quantity: 0n, value: parseMoney(input.amount) * (input.kind === "value_out" ? -1n : 1n) });
  }
  const delta = input.kind === "count" ? quantity - current.quantity : input.kind === "loss" || input.kind === "adjust_out" ? -quantity : quantity;
  if (delta > 0n && !input.amount) throw new BusinessError("新增库存须填写本次入库总成本，可填 0");
  if (delta <= 0n && input.amount && parseMoney(input.amount) !== 0n) throw new BusinessError("减少库存时按当前均价自动转出价值");
  const kind = input.kind === "adjust_in" || input.kind === "adjust_out" ? "adjust" : input.kind;
  if (kind === "count") {
    changeDay(sql,row.id,input.date);
    const movement = delta ? postStock(sql, { ...input, kind, quantity: delta, value: delta > 0n ? parseMoney(input.amount) : undefined }).id : null;
    const id = randomUUID();
    sql.prepare("INSERT INTO inventory_counts VALUES (?,?,?,?,?,?,?)").run(id,row.id,input.date,current.quantity,quantity,movement,input.note);
    return { id };
  }
  return postStock(sql, { ...input, kind, quantity: delta, value: delta > 0n ? parseMoney(input.amount) : undefined });
}

function returnMaterial(sql: Sqlite, row: Material, input: Extract<Input, { type: "return_stock" }>, quantity: bigint) {
  const original = sql.prepare<[string, string], Movement>("SELECT * FROM inventory_movements WHERE id=? AND material_id=? AND kind='issue'").get(input.original,row.id);
  if (!original || input.date < original.business_date) throw new BusinessError("请选择这项物料的原领料记录与有效日期");
  const deducted = sql.prepare<[string], Pick<Movement,"quantity_micro" | "value_minor">>("SELECT quantity_micro,value_minor FROM inventory_movements WHERE original_id=? AND kind='return'")
    .all(original.id).reduce((total, line) => ({ quantity: total.quantity + line.quantity_micro, value: total.value + line.value_minor }), { quantity: 0n, value: 0n });
  const after = deducted.quantity + quantity;
  if (after > -original.quantity_micro) throw new BusinessError("退料数量超过原领料尚未退回的数量");
  const value = proportional(-original.value_minor, after, -original.quantity_micro) - deducted.value;
  const posted = postStock(sql, { ...input, kind: "return", quantity, value, orderId: original.order_id!, original: original.id });
  trimMaterialRecognition(sql, original.id, input.date);
  return posted;
}

export function runInventoryCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = commands.parse(raw);
  return runCommand(sql, key, input, () => {
    if (input.type === "save_material") return saveMaterial(sql,input);
    const row = material(sql,input.id);
    const href = `/inventory?id=${row.id}`;
    if (input.type === "material_status") {
      if (input.archived && stockPosition(sql,row.id).quantity !== 0n) throw new BusinessError("请先处理该物料的剩余库存");
      sql.prepare("UPDATE materials SET archived=? WHERE id=?").run(input.archived ? 1 : 0,row.id);
      return { id: row.id, label: row.sku, href };
    }
    const quantity = parseQuantity(input.quantity,Number(row.quantity_digits));
    if (input.type === "stock_count") return { id: stockCount(sql,row,input,quantity).id, label: row.sku, href };
    if (quantity === 0n) throw new BusinessError("业务数量须大于零");
    if (input.type === "return_stock") return { id: returnMaterial(sql,row,input,quantity).id, label: row.sku, href };
    if (row.archived) throw new BusinessError("请先重新启用物料");
    changeDay(sql,row.id,input.date);
    const own = reservations(sql,row.id).find((entry) => entry.orderId === input.orderId)?.quantity || 0n;
    if (input.type === "reserve_stock") {
      if (input.release ? quantity > own : quantity > stockPosition(sql,row.id).available) throw new BusinessError("预留释放超过原预留，或可用库存不足");
      if (!input.release) activeProject(sql,input.orderId,input.date);
      const id = recordReservation(sql,row.id,input.orderId,input.date,input.release ? -quantity : quantity,input.release ? "release" : "reserve",input.note);
      return { id, label: row.sku, href };
    }
    activeProject(sql,input.orderId,input.date);
    const consume = own < quantity ? own : quantity;
    const posted = postStock(sql, { ...input, kind: "issue", quantity: -quantity, consume });
    if (consume > 0n) recordReservation(sql,row.id,input.orderId,input.date,-consume,"consume",input.note,posted.id);
    if (posted.value < 0n) sql.prepare(`INSERT INTO project_costs (id,order_id,business_date,kind,amount_minor,detail,inventory_issue_id)
      VALUES (?,?,?,'other',?,?,?)`).run(randomUUID(),input.orderId,input.date,-posted.value,`领料 · ${row.sku} ${row.name}`,posted.id);
    return { id: posted.id, label: row.sku, href };
  });
}

export function averageCost(value: bigint, quantity: bigint) {
  if (!quantity) return "—";
  const millionth = proportional(value, quantityScale * 10_000n, quantity);
  const fraction = String(millionth % quantityScale).padStart(6, "0");
  return `${millionth / quantityScale}.${fraction}`;
}
