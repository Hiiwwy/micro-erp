import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sqlite } from "../db/database";
import { BusinessError, checkBusinessDate, MAX_MINOR, parseMoney } from "../domain/money";
import { contactFields } from "../domain/orders";
import { parseQuantity, parseUnitPrice, purchaseLineValue, quantityInput, quantityScale, unitPriceInput } from "../domain/quantity";
import { nextNumber, runCommand } from "./commands";

const id = z.uuid();
const money = z.string().trim().min(1).max(20);
const commands = z.discriminatedUnion("type", [
  contactFields.extend({ type: z.literal("new_supplier") }),
  contactFields.extend({ type: z.literal("edit_supplier"), id }),
  z.object({ type: z.literal("supplier_role"), id }),
  z.object({ type: z.literal("supplier_status"), id, archived: z.boolean() }),
  z.object({ type: z.literal("purchase_draft"), id: id.or(z.literal("")), supplierId: id, orderId: id.or(z.literal("")),
    purpose: z.enum(["stock", "project"]), date: z.string().max(10), freight: money, extra: money, note: z.string().trim().max(500),
    items: z.array(z.object({ description: z.string().trim().min(1).max(160), unitLabel: z.string().trim().min(1).max(16),
      quantity: quantityInput, price: unitPriceInput })).min(1).max(40) }),
]);
type Command = z.infer<typeof commands>;
type Input<T extends Command["type"]> = Extract<Command, { type: T }>;
type Supplier = z.infer<typeof contactFields> & { id: string; archived: bigint; customer: bigint };
export type Purchase = { id: string; number: string; supplier_id: string; supplier: string; order_id: string | null; project: string | null;
  business_date: string; confirmed_date: string | null; due_date: string; cancelled_date: string | null; purpose: "stock" | "project"; status: "draft" | "confirmed" | "cancelled";
  freight_minor: bigint; extra_minor: bigint; total_minor: bigint; note: string };
export type PurchaseItem = { id: string; description: string; unit_label: string; quantity_micro: bigint; unit_minor: bigint; line_minor: bigint;
  unit_price_micro: string | null; material_id: string | null };

export function originalUnitPrice(item: PurchaseItem) {
  return item.unit_price_micro === null ? item.unit_minor * 10_000n : BigInt(item.unit_price_micro);
}

export function listSuppliers(sql: Sqlite) {
  return sql.prepare<[], Supplier>(`SELECT c.id,c.name,c.person,c.phone,c.email,c.region,c.address,c.currency,c.terms,c.note,r.archived,
    EXISTS(SELECT 1 FROM contact_roles active WHERE active.contact_id=c.id AND active.role='customer' AND active.archived=0) AS customer
    FROM contacts c JOIN contact_roles r ON r.contact_id=c.id WHERE r.role='supplier' ORDER BY r.archived,c.name`).all();
}

export function supplierCandidates(sql: Sqlite) {
  return sql.prepare<[], { id: string; name: string }>(`SELECT id,name FROM contacts c WHERE
    EXISTS(SELECT 1 FROM contact_roles r WHERE r.contact_id=c.id AND r.role='customer')
    AND NOT EXISTS(SELECT 1 FROM contact_roles r WHERE r.contact_id=c.id AND r.role='supplier') ORDER BY name`).all();
}

export function listPurchases(sql: Sqlite, supplier?: string) {
  return sql.prepare<[string | null, string | null], Purchase>(`SELECT p.*,s.name AS supplier,o.name AS project FROM purchase_orders p
    JOIN contacts s ON s.id=p.supplier_id LEFT JOIN orders o ON o.id=p.order_id
    WHERE (? IS NULL OR p.supplier_id=?) ORDER BY p.business_date DESC,p.number DESC`).all(supplier || null, supplier || null);
}

export function purchaseItems(sql: Sqlite, id: string) {
  return sql.prepare<[string], PurchaseItem>("SELECT * FROM purchase_items WHERE purchase_id=? ORDER BY position").all(id);
}

export function availableProjects(sql: Sqlite) {
  return sql.prepare<[], { id: string; name: string; number: string }>(`SELECT id,name,number FROM orders
    WHERE confirmed_date IS NOT NULL AND status NOT IN ('cancelled','completed') ORDER BY business_date DESC,number DESC`).all();
}

function saveSupplier(sql: Sqlite, input: Exclude<Command, Input<"purchase_draft">>) {
  if (input.type === "supplier_role") {
    const contact = sql.prepare<[string], { name: string }>("SELECT name FROM contacts WHERE id=?").get(input.id);
    if (!contact) throw new BusinessError("找不到往来单位");
    sql.prepare(`INSERT INTO contact_roles (contact_id,role) VALUES (?,'supplier') ON CONFLICT DO NOTHING`).run(input.id);
    return { id: input.id, label: contact.name, href: `/suppliers?id=${input.id}` };
  }
  if (input.type !== "new_supplier" && !sql.prepare("SELECT 1 FROM contact_roles WHERE contact_id=? AND role='supplier'").get(input.id)) {
    throw new BusinessError("找不到供应商档案");
  }
  if (input.type === "supplier_status") {
    sql.prepare("UPDATE contact_roles SET archived=? WHERE contact_id=? AND role='supplier'").run(input.archived ? 1 : 0, input.id);
    return { id: input.id, label: input.archived ? "供应商已归档" : "供应商已启用" };
  }
  const id = input.type === "new_supplier" ? randomUUID() : input.id;
  const values = [input.name,input.person,input.phone,input.email,input.region,input.address,input.currency,input.terms,input.note,id];
  if (input.type === "new_supplier") {
    sql.prepare(`INSERT INTO contacts (name,person,phone,email,region,address,currency,terms,note,id) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...values);
    sql.prepare("INSERT INTO contact_roles (contact_id,role) VALUES (?,'supplier')").run(id);
  } else {
    sql.prepare(`UPDATE contacts SET name=?,person=?,phone=?,email=?,region=?,address=?,currency=?,terms=?,note=? WHERE id=?`).run(...values);
  }
  return { id, label: input.name, href: `/suppliers?id=${id}` };
}

function savePurchase(sql: Sqlite, input: Input<"purchase_draft">) {
  checkBusinessDate(input.date);
  const original = input.id ? sql.prepare<[string], { number: string; status: string }>("SELECT number,status FROM purchase_orders WHERE id=?").get(input.id) : null;
  if (input.id && original?.status !== "draft") throw new BusinessError("只能编辑采购草稿");
  if (!sql.prepare("SELECT 1 FROM contact_roles WHERE contact_id=? AND role='supplier' AND archived=0").get(input.supplierId)) throw new BusinessError("请选择启用的供应商");
  if (input.purpose === "project" && !availableProjects(sql).some((row) => row.id === input.orderId)) throw new BusinessError("项目采购须选择可用的订单");
  if (input.purpose === "stock" && input.orderId) throw new BusinessError("库存备货不关联订单");

  const freight = parseMoney(input.freight);
  const extra = parseMoney(input.extra);
  const items = input.items.map((item) => {
    const quantity = parseQuantity(item.quantity);
    if (quantity === 0n) throw new BusinessError("采购数量须大于零");
    const price = parseUnitPrice(item.price);
    return { ...item, quantity, price, total: purchaseLineValue(price, quantity) };
  });
  const total = items.reduce((sum, item) => sum + item.total, freight + extra);
  if (total <= 0n || total > MAX_MINOR) throw new BusinessError("采购金额须大于零且在可入账范围内");
  const id = input.id || randomUUID();
  const number = original?.number || nextNumber(sql, "PO", input.date);
  sql.prepare(`INSERT INTO purchase_orders (id,number,supplier_id,order_id,business_date,purpose,currency,status,freight_minor,extra_minor,total_minor,note)
    VALUES (?,?,?,?,?,?,'CNY','draft',?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    supplier_id=excluded.supplier_id,order_id=excluded.order_id,business_date=excluded.business_date,purpose=excluded.purpose,
    freight_minor=excluded.freight_minor,extra_minor=excluded.extra_minor,total_minor=excluded.total_minor,note=excluded.note`)
    .run(id, number, input.supplierId, input.orderId || null, input.date, input.purpose, freight, extra, total, input.note);
  if (original) sql.prepare("DELETE FROM purchase_items WHERE purchase_id=?").run(id);
  const insert = sql.prepare(`INSERT INTO purchase_items (id,purchase_id,position,description,unit_label,quantity_micro,unit_minor,line_minor,unit_price_micro)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  items.forEach((item, index) => insert.run(randomUUID(), id, index + 1, item.description, item.unitLabel, item.quantity,
    purchaseLineValue(item.price,quantityScale), item.total, item.price.toString()));
  return { id, label: number, href: `/purchases?id=${id}` };
}

export function runProcurementCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = commands.parse(raw);
  return runCommand(sql, key, input, () => input.type === "purchase_draft" ? savePurchase(sql, input) : saveSupplier(sql, input));
}
