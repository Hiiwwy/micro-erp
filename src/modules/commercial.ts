import { createHash, randomUUID } from "node:crypto";
import type { Sqlite } from "../db/database";
import { commercialCommand, commercialDraftHref, documentTypes, type CommercialData, type DocumentType, type StatementData } from "../domain/commercial";
import { transactionKinds } from "../domain/funds";
import { BusinessError, today } from "../domain/money";
import { nextNumber, runCommand } from "./commands";
import { customerStatement, orderDetails } from "./orders";
import { receiptAssets, studioProfile } from "./receipts";

type Source = {
  order: string | null; revision: string | null; transaction: string | null; delivery: string | null;
  customer: string | null; statementDate: string | null;
};
type DocumentRow = {
  id: string; number: string; type: DocumentType; order_id: string | null; revision_id: string | null;
  transaction_id: string | null; delivery_id: string | null; issued_date: string;
  customer_id: string | null; statement_date: string | null;
  template_version: bigint; data: string; voided_at: string | null; void_reason: string | null;
};

function unpack(row: DocumentRow) {
  const sourceId = row.transaction_id ?? row.delivery_id ?? row.customer_id ?? row.order_id!;
  return { ...row, sourceId, snapshot: JSON.parse(row.data) as CommercialData };
}

function orderDocument(sql: Sqlite, id: string) {
  const order = orderDetails(sql, id);
  if (order.status === "cancelled") throw new BusinessError("请选择未取消的订单");
  return {
    source: { order: order.id, revision: order.revision.id, transaction: null, delivery: null, customer: null, statementDate: null },
    data: {
      customer: order.customer, order: order.number, project: order.name, orderDate: order.business_date, currency: order.currency, digits: order.digits,
      total: String(order.revision.total_minor),
      items: order.items.map((item) => ({ description: item.description, quantity: String(item.quantity), unit: String(item.unit_minor), value: String(item.total_minor) })),
      plans: order.plan.map((row) => ({ label: row.label, due: row.due_date, value: String(row.amount_minor) })),
    },
    reversed: false,
    returnHref: `/orders/${id}`,
    returnLabel: "返回订单",
  };
}

function paymentDocument(sql: Sqlite, id: string) {
  const row = sql.prepare<[string], {
    number: string; date: string; kind: "expense" | "other_out"; account: string; currency: string; digits: bigint;
    amount: bigint; fee: bigint; recipient: string | null; reference: string | null; order_id: string | null;
    category: string | null; note: string; reversed: bigint;
  }>(`
    SELECT t.number,t.business_date AS date,t.kind,a.name AS account,e.currency,c.minor_digits AS digits,-e.amount_minor AS amount,
      COALESCE((SELECT -SUM(f.amount_minor) FROM transaction_entries f WHERE f.transaction_id=t.id AND f.economic_kind='fee'),0) AS fee,
      COALESCE(supplier.name,customer.name) AS recipient,COALESCE(purchase.number,orders.number) AS reference,
      COALESCE(purchase.order_id,orders.id) AS order_id,cat.name AS category,t.note,
      EXISTS(SELECT 1 FROM transactions reversal WHERE reversal.original_id=t.id) AS reversed
    FROM transactions t JOIN transaction_entries e ON e.transaction_id=t.id AND e.line_no=1
    JOIN accounts a ON a.id=e.account_id JOIN currencies c ON c.code=e.currency
    LEFT JOIN categories cat ON cat.id=t.category_id
    LEFT JOIN purchase_payments pp ON pp.transaction_id=t.id AND pp.kind='payment'
    LEFT JOIN purchase_orders purchase ON purchase.id=pp.purchase_id LEFT JOIN contacts supplier ON supplier.id=purchase.supplier_id
    LEFT JOIN order_payments refund ON refund.transaction_id=t.id AND refund.original_payment_id IS NOT NULL
    LEFT JOIN project_cost_payments cp ON cp.transaction_id=t.id LEFT JOIN project_costs cost ON cost.id=cp.cost_id
    LEFT JOIN orders ON orders.id=COALESCE(refund.order_id,cost.order_id) LEFT JOIN contacts customer ON customer.id=CASE WHEN refund.order_id IS NOT NULL THEN orders.customer_id END
    WHERE t.id=? AND t.kind IN ('expense','other_out') AND e.amount_minor<0 AND e.economic_kind IN ('expense','other')
  `).get(id);
  if (!row) throw new BusinessError("请选择已过账的外部付款");
  return {
    source: { order: row.order_id, revision: null, transaction: id, delivery: null, customer: null, statementDate: null },
    data: {
      reference: row.number, party: row.recipient ?? "", currency: row.currency, digits: Number(row.digits),
      total: String(row.amount), paymentDate: row.date, account: row.account, fee: String(row.fee),
      related: row.reference ?? "", purpose: row.category ?? transactionKinds[row.kind], note: row.note,
    },
    reversed: Boolean(row.reversed),
    returnHref: `/flows?number=${encodeURIComponent(row.number)}`,
    returnLabel: "返回付款流水",
  };
}

function deliveryDocument(sql: Sqlite, id: string) {
  const row = sql.prepare<[string], {
    order_id: string; number: string; name: string; customer: string; business_date: string; detail: string; is_final: bigint;
  }>(`
    SELECT d.order_id,o.number,o.name,c.name AS customer,d.business_date,d.detail,d.is_final
    FROM order_deliveries d JOIN orders o ON o.id=d.order_id JOIN contacts c ON c.id=o.customer_id WHERE d.id=?
  `).get(id);
  if (!row) throw new BusinessError("请选择已登记的交付批次");
  return {
    source: { order: row.order_id, revision: null, transaction: null, delivery: id, customer: null, statementDate: null },
    data: { reference: row.number, party: row.customer, project: row.name, deliveryDate: row.business_date, detail: row.detail, final: Boolean(row.is_final) },
    reversed: false,
    returnHref: `/orders/${row.order_id}#recognition`,
    returnLabel: "返回交付记录",
  };
}

function statementDocument(sql: Sqlite, id: string, date: string) {
  const { customer, orders, movements } = customerStatement(sql, id, date);
  const totals = new Map<string, { currency: string; digits: number; contract: bigint; received: bigint; outstanding: bigint; excess: bigint }>();
  const orderRows = orders.map((order) => {
    const { currency, digits, received, outstanding, excess } = order;
    const contract = order.revision.total_minor;
    const total = totals.get(currency) ?? { currency, digits, contract: 0n, received: 0n, outstanding: 0n, excess: 0n };
    total.contract += contract;
    total.received += received;
    total.outstanding += outstanding;
    total.excess += excess;
    totals.set(currency, total);
    return { number: order.number, project: order.name, currency, digits, contract: String(contract), received: String(received),
      outstanding: String(outstanding), excess: String(excess) };
  });
  const data: StatementData = {
    party: customer, reference: date, asOf: date, orders: orderRows,
    totals: [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map((row) => ({
      ...row, contract: String(row.contract), received: String(row.received), outstanding: String(row.outstanding), excess: String(row.excess),
    })),
    movements: movements.map((row) => ({ ...row, amount: String(row.amount), digits: Number(row.digits),
      originalAmount: String(row.originalAmount), originalDigits: Number(row.originalDigits) })),
  };
  return {
    source: { order: null, revision: null, transaction: null, delivery: null, customer: id, statementDate: date },
    data, reversed: false, returnHref: `/customers?id=${id}`, returnLabel: "返回客户",
  };
}

function documentSource(sql: Sqlite, id: string, type: DocumentType, statementDate?: string) {
  switch (type) {
    case "payment_voucher": return paymentDocument(sql, id);
    case "delivery_note": return deliveryDocument(sql, id);
    case "customer_statement": return statementDocument(sql, id, statementDate ?? today());
    default: return orderDocument(sql, id);
  }
}

export function commercialDraft(sql: Sqlite, id: string, type: DocumentType, statementDate?: string) {
  const draft = documentSource(sql, id, type, statementDate);
  const profile = studioProfile(sql);
  const data: CommercialData = { ...draft.data, studio: profile.name, contact: profile.contact, logoId: profile.logo_id };
  const { source } = draft;
  const digest = createHash("sha256").update(JSON.stringify({ type, source, data })).digest("hex");
  const active = sql.prepare<Source & { type: DocumentType }, { id: string; number: string }>(`
    SELECT id,number FROM commercial_documents
    WHERE type=@type AND voided_at IS NULL AND (
      revision_id=@revision OR transaction_id=@transaction OR delivery_id=@delivery OR (customer_id=@customer AND statement_date=@statementDate)
    )
  `).get({ ...source, type });
  return { ...draft, data, digest, active };
}

export function commercialDocument(sql: Sqlite, id: string) {
  const row = sql.prepare<[string], DocumentRow & { reversed: bigint }>(`
    SELECT d.*, EXISTS(SELECT 1 FROM transactions t WHERE t.original_id=d.transaction_id) AS reversed
    FROM commercial_documents d WHERE d.id=?
  `).get(id);
  return row ? { ...unpack(row), reversed: Boolean(row.reversed) } : undefined;
}

export function commercialDocuments(sql: Sqlite) {
  return sql.prepare<[], DocumentRow & { reversed: bigint }>(`
    SELECT d.*, EXISTS(SELECT 1 FROM transactions t WHERE t.original_id=d.transaction_id) AS reversed
    FROM commercial_documents d ORDER BY issued_date DESC,rowid DESC LIMIT 100
  `).all().map((row) => ({ ...unpack(row), reversed: Boolean(row.reversed) }));
}

export function commercialLogo(sql: Sqlite, data: CommercialData) {
  return receiptAssets(sql, { logoId: data.logoId, stampId: null }).logo;
}

const prefixes: Record<DocumentType, string> = { quotation: "QUO", proforma: "PI", payment_voucher: "PAY", delivery_note: "DEL", customer_statement: "STA" };

export function runCommercialCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = commercialCommand.parse(raw);
  const auditInput = input.command === "issue"
    ? { ...input, documentType: input.type, type: "issue_commercial" }
    : { ...input, documentType: null, type: "void_commercial" };
  return runCommand(sql, key, auditInput, () => {
    if (input.command === "void") {
      const document = commercialDocument(sql, input.id);
      if (!document || document.voided_at) throw new BusinessError("请选择有效单据");
      sql.prepare("UPDATE commercial_documents SET voided_at=?,void_reason=? WHERE id=?").run(new Date().toISOString(), input.note, document.id);
      return { id: document.id, label: `${documentTypes[document.type]}已作废`, href: commercialDraftHref(document.type, document.sourceId, document.statement_date) };
    }
    const preview = commercialDraft(sql, (input.sourceId ?? input.orderId)!, input.type, input.statementDate);
    if (preview.reversed) throw new BusinessError("该付款已经冲销，无法签发付款凭证");
    if (preview.active) return { id: preview.active.id, label: preview.active.number, href: `/commercial/${preview.active.id}` };
    if (!preview.data.studio) throw new BusinessError("请先配置工作室名称");
    if (input.digest !== preview.digest) throw new BusinessError("来源记录或抬头资料已更新，请刷新预览后签发");
    const date = today();
    const id = randomUUID();
    const number = nextNumber(sql, prefixes[input.type], date);
    const { order, revision, transaction, delivery, customer, statementDate } = preview.source;
    sql.prepare(`INSERT INTO commercial_documents
      (id,number,type,order_id,revision_id,transaction_id,delivery_id,customer_id,statement_date,issued_date,template_version,data,logo_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).run(id, number, input.type, order, revision, transaction, delivery, customer, statementDate, date,
      JSON.stringify(preview.data), preview.data.logoId);
    return { id, label: number, href: `/commercial/${id}` };
  });
}
