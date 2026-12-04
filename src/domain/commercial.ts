import { z } from "zod";
import { formatAmount } from "./number-display";

export const documentTypes = { quotation: "报价单", proforma: "形式发票", payment_voucher: "付款凭证", delivery_note: "送货单", customer_statement: "客户对账单" } as const;
export type DocumentType = keyof typeof documentTypes;

export function isDocumentType(value: unknown): value is DocumentType {
  return typeof value === "string" && Object.hasOwn(documentTypes, value);
}

export function commercialDraftHref(type: DocumentType, id: string, statementDate?: string | null) {
  const query = new URLSearchParams({ type });
  if (statementDate) query.set("date", statementDate);
  return `/commercial/new/${id}?${query}`;
}

export const commercialCommand = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("issue"), sourceId: z.uuid().optional(), orderId: z.uuid().optional(),
    statementDate: z.iso.date().optional(), type: z.enum(Object.keys(documentTypes) as [DocumentType, ...DocumentType[]]), digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).refine((input) => {
    const orderType = input.type === "quotation" || input.type === "proforma";
    const hasSource = Boolean(input.sourceId && !input.orderId || orderType && input.orderId && !input.sourceId);
    return hasSource && Boolean(input.statementDate) === (input.type === "customer_statement");
  }),
  z.object({ command: z.literal("void"), id: z.uuid(), note: z.string().trim().min(2).max(500) }),
]);

type StatementBalance = {
  currency: string; digits: number; contract: string; received: string; outstanding: string; excess: string;
};
export type StatementData = {
  party: string; reference: string; asOf: string;
  totals: StatementBalance[];
  orders: (StatementBalance & { number: string; project: string })[];
  movements: { order: string; number: string; date: string; refundOf: string | null; amount: string; currency: string; digits: number;
    originalAmount: string; originalCurrency: string; originalDigits: number }[];
};

type StudioData = { studio: string; contact: string; logoId: string | null };
export type CommercialData = StudioData & ({
  customer: string; project: string; order: string; orderDate: string;
  currency: string; digits: number; total: string;
  items: { description: string; quantity: string; unit: string; value: string }[];
  plans: { label: string; due: string; value: string }[];
} | {
  party: string; reference: string; paymentDate: string; account: string; currency: string; digits: number;
  total: string; fee: string; related: string; purpose: string; note: string;
} | {
  party: string; reference: string; project: string; deliveryDate: string; detail: string; final: boolean;
} | StatementData);

const escape = (value: string) => value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]!);
const field = (label: string, value: string) => value
  ? `<div><dt>${label}</dt><dd style="white-space:pre-wrap">${escape(value)}</dd></div>` : "";

export function commercialSummary(data: CommercialData) {
  return "order" in data ? { reference: data.order, party: data.customer } : { reference: data.reference, party: data.party };
}

function statementMarkup(data: StatementData, heading: string) {
  const amount = (value: string, code: string, digits: number) => `${formatAmount(BigInt(value), "", digits)} ${escape(code)}`;
  const balanceColumns = "<th>有效合同额</th><th>净收款</th><th>待收余额</th><th>超收待处理</th>";
  const balances = (row: StatementBalance) => [row.contract, row.received, row.outstanding, row.excess]
    .map((value) => `<td class="value">${amount(value, row.currency, row.digits)}</td>`).join("");
  return `<main class="receipt">${heading}<dl>
    ${field("客户 / Customer", data.party)}${field("截至日期 / As of", data.asOf)}</dl>
    <p class="quiet">按订单币种汇总截至日的有效合同及累计收退款。超额收款单列。</p>
    <h2>按币种汇总</h2>
    ${data.totals.length ? `<table class="statement-table"><thead><tr><th>订单币种</th>${balanceColumns}</tr></thead><tbody>
    ${data.totals.map((row) => `<tr><td>${escape(row.currency)}</td>${balances(row)}</tr>`).join("")}</tbody></table>` : '<p class="quiet">截至此日无已确认订单。</p>'}
    ${data.orders.length ? `<h2>订单明细</h2><table class="statement-table"><thead><tr><th>订单 / 项目</th>${balanceColumns}</tr></thead><tbody>
    ${data.orders.map((row) => `<tr><td>${escape(row.number)}<small>${escape(row.project)}</small></td>${balances(row)}</tr>`).join("")}</tbody></table>` : ""}
    <h2>收退款明细</h2>
    ${data.movements.length ? `<table class="statement-table"><thead><tr><th>日期</th><th>流水 / 原收款</th><th>订单</th><th>订单币核销</th><th>客户实付 / 实退</th></tr></thead><tbody>
    ${data.movements.map((row) => {
      const sign = row.refundOf ? "−" : "+";
      return `<tr><td>${escape(row.date)}</td><td>${row.refundOf ? "退款" : "收款"} ${escape(row.number)}
        ${row.refundOf ? `<small>${escape(row.refundOf)}</small>` : ""}</td><td>${escape(row.order)}</td>
        <td class="value">${sign}${amount(row.amount, row.currency, row.digits)}</td>
        <td class="value">${sign}${amount(row.originalAmount, row.originalCurrency, row.originalDigits)}</td></tr>`;
    }).join("")}</tbody></table>` : '<p class="quiet">截至此日无收退款。</p>'}</main>`;
}

export function commercialMarkup(data: CommercialData, type: DocumentType, number: string, date: string, logo?: string, voided = false, reversed = false) {
  const english = { quotation: "Quotation", proforma: "Proforma Invoice", payment_voucher: "Payment Voucher", delivery_note: "Delivery Note", customer_statement: "Customer Statement" };
  const heading = `<header><div><p class="issuer">${escape(data.studio)}</p><p class="quiet">${escape(data.contact)}</p></div>
    ${logo ? `<img class="logo" alt="Logo" src="${escape(logo)}">` : ""}</header>
    <h1>${documentTypes[type]}</h1><p class="quiet">${english[type]}</p>
    ${voided ? '<p class="void">已作废 / Void</p>' : ""}
    ${reversed ? '<p class="void">原付款已冲销 / Payment reversed</p>' : ""}
    <p class="quiet">${escape(number)} · ${escape(date)}</p>`;
  if ("asOf" in data) return statementMarkup(data, heading);
  if ("deliveryDate" in data) {
    return `<main class="receipt">${heading}<dl>
      ${field("客户 / Customer", data.party)}${field("关联订单 / Order", data.reference)}
      ${field("项目 / Project", data.project)}${field("交付日期 / Delivery date", data.deliveryDate)}
      ${field("交付批次 / Delivery type", data.final ? "最终交付 / Final delivery" : "分批交付 / Partial delivery")}
      ${field("本批交付说明 / Batch details", data.detail)}</dl></main>`;
  }
  const amount = (value: string) => `${formatAmount(BigInt(value), "", data.digits)} ${escape(data.currency)}`;
  if ("paymentDate" in data) {
    return `<main class="receipt">${heading}<dl>
      ${field("付款日期 / Payment date", data.paymentDate)}${field("付款流水 / Transaction", data.reference)}
      ${field("付款账户 / Account", data.account)}${field("收款方 / Payee", data.party)}
      ${field("用途 / Purpose", data.purpose)}${field("关联业务 / Reference", data.related)}
      ${field("备注 / Notes", data.note)}
      </dl><div class="amount">${amount(data.total)}</div><p class="amount-label">实际付款本金 / Payment amount</p>
      ${BigInt(data.fee) > 0n ? `<dl>${field("手续费 / Fee", amount(data.fee))}${field("账户总扣款 / Total debit", amount(String(BigInt(data.total) + BigInt(data.fee))))}</dl>` : ""}
      <p class="quiet">本单据用于记录付款，不作为法定税务发票。</p></main>`;
  }
  return `<main class="receipt">${heading}
    <dl>${field("客户 / Customer", data.customer)}${field("关联订单 / Order", data.order)}
      ${field("项目 / Project", data.project)}${field("订单日期 / Order date", data.orderDate)}</dl>
    <table style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:13px"><thead><tr><th align="left">项目 / Item</th><th align="right">数量</th><th align="right">单价</th><th align="right">金额</th></tr></thead><tbody>
    ${data.items.map((item) => `<tr style="border-top:1px solid #e4e7e5"><td style="padding:6px 0;overflow-wrap:anywhere">${escape(item.description)}</td>
      <td align="right">${BigInt(item.quantity).toLocaleString("zh-CN")}</td><td align="right">${amount(item.unit)}</td><td align="right">${amount(item.value)}</td></tr>`).join("")}</tbody></table>
    <div class="amount">${amount(data.total)}</div><p class="amount-label">合同合计 / Total</p>
    ${data.plans.length ? `<dl>${data.plans.map((plan) => `<div><dt>${escape(plan.label)}${plan.due ? ` · ${escape(plan.due)}` : ""}</dt><dd>${amount(plan.value)}</dd></div>`).join("")}</dl>` : ""}
    <p class="quiet">${type === "quotation" ? "报价以列示的订单版本为准。" : "形式发票用于通知付款条件，不作为法定税务发票。"}</p></main>`;
}
