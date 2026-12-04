import { currency } from "./currencies";
import { createHash, randomUUID } from "node:crypto";
import type { Sqlite } from "../db/database";
import { BusinessError, today } from "../domain/money";
import { receiptCommand, type Language, type ReceiptData } from "../domain/receipts";
import { nextNumber, runCommand } from "./commands";
import { getOrder, orderDetails } from "./orders";

const templateVersion = 1;
const sha = (source: string | Buffer) => createHash("sha256").update(source).digest("hex");
const emptyProfile = { name: "", contact: "", logo_id: null, stamp_id: null };
type Asset = { id: string; mime: string; content: Buffer };
type Profile = { name: string; contact: string; logo_id: string | null; stamp_id: string | null };

export async function uploadedAsset(file: FormDataEntryValue | null, imageOnly: boolean): Promise<Asset | null> {
  if (!(file instanceof File) || !file.size) return null;
  if (file.size > 1024 * 1024) throw new BusinessError("单个附件或图片须小于 1 MiB");
  const content = Buffer.from(await file.arrayBuffer());
  const mime = content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png"
    : content[0] === 255 && content[1] === 216 && content[2] === 255 ? "image/jpeg"
      : content.subarray(0, 5).toString() === "%PDF-" && !imageOnly ? "application/pdf" : "";
  if (!mime) throw new BusinessError(imageOnly ? "请上传 PNG 或 JPEG 图片" : "仅支持 PDF、PNG 或 JPEG 附件");
  return { id: sha(content), mime, content };
}

function storeAsset(sql: Sqlite, asset: Asset) {
  sql.prepare("INSERT OR IGNORE INTO studio_assets VALUES (?,?,?)").run(asset.id, asset.mime, asset.content);
}

export function studioProfile(sql: Sqlite) {
  return sql.prepare<[], Profile>("SELECT name,contact,logo_id,stamp_id FROM studio_profile WHERE id=1").get() || emptyProfile;
}

function assetUrl(sql: Sqlite, id: string | null) {
  const asset = id ? sql.prepare<[string], Asset>("SELECT * FROM studio_assets WHERE id=?").get(id) : undefined;
  return asset ? `data:${asset.mime};base64,${asset.content.toString("base64")}` : undefined;
}

export function receiptAssets(sql: Sqlite, data: Pick<ReceiptData, "logoId" | "stampId">) {
  return { logo: assetUrl(sql, data.logoId), stamp: assetUrl(sql, data.stampId) };
}

export function receiptDraft(sql: Sqlite, paymentId: string) {
  const original = sql.prepare<[string], { order_id: string }>("SELECT order_id FROM order_payments WHERE transaction_id=? AND original_payment_id IS NULL").get(paymentId);
  if (!original) throw new BusinessError("请选择一笔客户收款");
  const order = orderDetails(sql, original.order_id);
  const payment = order.payments.find((row) => row.id === paymentId)!;
  const profile = studioProfile(sql);
  const data: ReceiptData = { studio: profile.name, contact: profile.contact, customer: order.customer, order: order.number, project: order.name,
    paidAt: payment.date, method: payment.method, amount: payment.originalAmount.toString(), refunded: (payment.amount - payment.refundable).toString(), total: order.revision.total_minor.toString(),
    collected: order.received.toString(), outstanding: order.outstanding.toString(), note: payment.note, logoId: profile.logo_id, stampId: profile.stamp_id };
  if (payment.originalCurrency !== "CNY" || order.currency !== "CNY") {
    data.currency = payment.originalCurrency;
    data.digits = currency(sql, payment.originalCurrency).digits;
    data.orderCurrency = order.currency;
    data.orderDigits = order.digits;
  }
  const active = sql.prepare<[string], { id: string; number: string }>("SELECT id,number FROM receipts WHERE transaction_id=? AND voided_at IS NULL").get(paymentId);
  return { data, stamp: sha(JSON.stringify(data)), active, orderId: order.id, refunded: payment.refundable < payment.amount, paymentNumber: payment.number };
}

type ReceiptRow = {
  id: string; number: string; transaction_id: string; issued_date: string; template_version: bigint; language: Language;
  show_totals: bigint; show_stamp: bigint; data: string; voided_at: string | null; void_reason: string | null; supersedes_id: string | null;
  order_id: string; refunded: bigint;
};

const select = `SELECT d.*,p.order_id,EXISTS(SELECT 1 FROM order_payments r WHERE r.original_payment_id=d.transaction_id) AS refunded
  FROM receipts d JOIN order_payments p ON p.transaction_id=d.transaction_id`;

export function listReceipts(sql: Sqlite) {
  return sql.prepare<[], ReceiptRow>(`${select} ORDER BY d.issued_date DESC,d.rowid DESC`).all().map((row) => ({ ...row, snapshot: JSON.parse(row.data) as ReceiptData }));
}

export function getReceipt(sql: Sqlite, id: string) {
  const row = sql.prepare<[string], ReceiptRow>(`${select} WHERE d.id=?`).get(id);
  if (!row) return undefined;
  return { ...row, snapshot: JSON.parse(row.data) as ReceiptData };
}

export function orderAttachments(sql: Sqlite, id: string) {
  return sql.prepare<[string], { id: string; name: string; mime: string; size: bigint }>(`
    SELECT l.id,l.name,a.mime,length(a.content) AS size FROM order_attachments l JOIN studio_assets a ON a.id=l.asset_id
    WHERE l.order_id=? ORDER BY l.created_at DESC
  `).all(id);
}

export function purchaseAttachments(sql: Sqlite, id: string) {
  return sql.prepare<[string], { id: string; name: string; mime: string; size: bigint }>(`
    SELECT l.id,l.name,a.mime,length(a.content) AS size FROM purchase_attachments l JOIN studio_assets a ON a.id=l.asset_id
    WHERE l.purchase_id=? ORDER BY l.created_at DESC
  `).all(id);
}

export function getAttachment(sql: Sqlite, id: string) {
  return sql.prepare<[string, string], Asset & { name: string }>(`SELECT a.*,l.name FROM order_attachments l JOIN studio_assets a ON a.id=l.asset_id WHERE l.id=?
    UNION ALL SELECT a.*,l.name FROM purchase_attachments l JOIN studio_assets a ON a.id=l.asset_id WHERE l.id=?`).get(id,id);
}

export function runReceiptCommand(sql: Sqlite, key: string, raw: unknown, assets: Asset[] = []) {
  const input = receiptCommand.parse(raw);
  const uploaded = new Map(assets.map((asset) => [asset.id, asset]));
  return runCommand(sql, key, input, () => {
    if (input.type === "studio_profile") {
      const previous = studioProfile(sql);
      const saveImage = (id: string | null, old: string | null, remove: boolean) => {
        const asset = id ? uploaded.get(id) : undefined;
        if (id && !asset) throw new BusinessError("上传图片缺失");
        if (asset) storeAsset(sql, asset);
        return id || (remove ? null : old);
      };
      const logo = saveImage(input.logo, previous.logo_id, input.removeLogo);
      const stamp = saveImage(input.stamp, previous.stamp_id, input.removeStamp);
      sql.prepare(`INSERT INTO studio_profile VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,contact=excluded.contact,logo_id=excluded.logo_id,stamp_id=excluded.stamp_id`).run(input.name, input.contact, logo, stamp);
      return { id: "studio", label: "工作室资料" };
    }
    if (input.type === "attach_order" || input.type === "attach_purchase") {
      const purchase = input.type === "attach_purchase";
      if (purchase) {
        if (!sql.prepare("SELECT 1 FROM purchase_orders WHERE id=?").get(input.id)) throw new BusinessError("找不到采购单");
      } else getOrder(sql,input.id);
      const asset = uploaded.get(input.asset);
      if (!asset) throw new BusinessError("请选择待上传附件");
      storeAsset(sql, asset);
      const table = purchase ? "purchase_attachments" : "order_attachments";
      const owner = purchase ? "purchase_id" : "order_id";
      const existed = sql.prepare<[string, string, string], { id: string }>(`SELECT id FROM ${table} WHERE ${owner}=? AND asset_id=? AND name=?`)
        .get(input.id, asset.id, input.name);
      const id = existed?.id || randomUUID();
      if (!existed) sql.prepare(`INSERT INTO ${table} VALUES (?,?,?,?,?)`).run(id, input.id, asset.id, input.name, new Date().toISOString());
      return { id, label: input.name, href: `/attachments/${id}` };
    }
    if (input.type === "void_receipt") {
      const receipt = getReceipt(sql, input.id);
      if (!receipt || receipt.voided_at) throw new BusinessError("请选择一份有效凭证");
      sql.prepare("UPDATE receipts SET voided_at=?,void_reason=? WHERE id=?").run(new Date().toISOString(), input.note, input.id);
      return { id: receipt.id, label: "凭证已作废", href: `/receipts/new/${receipt.transaction_id}` };
    }
    const draft = receiptDraft(sql, input.id);
    if (draft.active) return { id: draft.active.id, label: draft.active.number, href: `/receipts/${draft.active.id}` };
    if (!draft.data.studio) throw new BusinessError("请先设置工作室名称");
    if (draft.stamp !== input.stamp) throw new BusinessError("预览后订单或工作室资料发生变化，请刷新并重新核对");
    if (draft.refunded && !sql.prepare("SELECT 1 FROM order_allocations WHERE receipt_id=? GROUP BY receipt_id HAVING SUM(amount_minor)>0").get(input.id)) {
      throw new BusinessError("原收款已全额退回，无法开具有效凭证");
    }
    const previous = sql.prepare<[string], { id: string }>("SELECT id FROM receipts WHERE transaction_id=? ORDER BY rowid DESC LIMIT 1").get(input.id);
    const id = randomUUID();
    const date = today();
    const number = nextNumber(sql, "REC", date);
    sql.prepare(`INSERT INTO receipts (id,number,transaction_id,issued_date,template_version,language,show_totals,show_stamp,data,logo_id,stamp_id,supersedes_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, number, input.id, date, draft.data.currency ? templateVersion + 1 : templateVersion, input.language, input.showTotals ? 1 : 0,
      input.showStamp ? 1 : 0, JSON.stringify(draft.data), draft.data.logoId, draft.data.stampId, previous?.id || null);
    return { id, label: number, href: `/receipts/${id}` };
  });
}
