import { formatAmount } from "./number-display";
import { paymentMethods } from "./orders";
import type { ReceiptData, ReceiptPresentation } from "./receipts";

const escape = (value: string) => value.replace(/[&<>'"]/g, (part) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[part]!);
const englishMethods = { bank: "Bank transfer", alipay: "Alipay", wechat: "WeChat Pay", cash: "Cash", other: "Other" };

export const receiptCss = `
  * { box-sizing: border-box; }
  html,body { margin: 0; background: white; } body { color:#27272a; font-family:"Noto Sans SC",system-ui,sans-serif; }
  main.receipt { background:white; width:760px; max-width:100%; min-height:540px; padding:45px 48px; margin:0 auto; }
  .receipt header { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; border-top:5px solid #2d6a56; padding-top:23px; }
  .receipt h1 { margin:24px 0 7px; font-size:32px; line-height:1.22; color:#27272a; }
  .receipt .issuer { margin:0; font-weight:700; font-size:17px; } .receipt .quiet { color:#5e6460; font-size:13px; overflow-wrap:anywhere; }
  .receipt .amount { font:700 42px/1.25 ui-monospace,monospace; margin:13px 0 5px; color:#214e40; overflow-wrap:anywhere; }
  .receipt .amount-label { color:#2d6a56; font-size:13px; font-weight:600; }
  .receipt dl { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px 20px; border-top:1px solid #e4e7e5; border-bottom:1px solid #e4e7e5; padding:15px 0; margin:22px 0; }
  .receipt dt { color:#5e6460; font-size:12px; } .receipt dd { margin:2px 0 0; font-size:14px; overflow-wrap:anywhere; }
  .receipt p { margin:5px 0; overflow-wrap:anywhere; } .receipt .logo { max-height:44px; max-width:110px; object-fit:contain; }
  .receipt .stamp { display:block; max-height:76px; max-width:122px; object-fit:contain; margin:10px 0 8px auto; }
  .receipt .void { color:#9b3f3b; font-weight:700; border:1px solid #9b3f3b; width:fit-content; padding:3px 8px; }
  .receipt h2 { margin:20px 0 8px; font-size:16px; }
  .statement-table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:12px; overflow-wrap:anywhere; }
  .statement-table th,.statement-table td { padding:7px 5px; border-bottom:1px solid #e4e7e5; vertical-align:top; text-align:right; }
  .statement-table th { background:#f7f8f7; color:#44534c; font-weight:600; }
  .statement-table th:first-child,.statement-table td:first-child { text-align:left; }
  .statement-table tr { break-inside:avoid; }
  .statement-table small { display:block; color:#5e6460; }
  .statement-table .value { font-variant-numeric:tabular-nums; }
  @media(max-width:500px) { .statement-table { font-size:10px; } .statement-table th,.statement-table td { padding:5px 3px; } }
  @media(max-width:500px) { main.receipt { padding:26px 20px; } .receipt h1 { font-size:25px; } .receipt .amount { font-size:34px; } }
  @page { size:A4; margin:8mm; }
  @media print { main.receipt { width:100%; max-width:none; } }
`;

export function receiptMarkup({ data, presentation, number, issuedDate, voided, logo, stamp }: {
  data: ReceiptData; presentation: ReceiptPresentation; number: string; issuedDate: string; voided?: boolean; logo?: string; stamp?: string;
}) {
  const text = (zh: string, en: string) => presentation.language === "zh" ? zh : presentation.language === "en" ? en : `${zh} / ${en}`;
  const format = (amount: string, code: string, digits: number) => `${formatAmount(BigInt(amount), "", digits)} ${code}`;
  const orderAmount = (amount: string) => format(amount, data.orderCurrency || "CNY", data.orderDigits ?? 2);
  const method = data.method as keyof typeof paymentMethods;
  const field = (zh: string, en: string, value: string) => `<div><dt>${text(zh, en)}</dt><dd>${escape(value)}</dd></div>`;
  return `<main class="receipt"><header><div><p class="issuer">${escape(data.studio || text("工作室名称", "Studio name"))}</p>
    ${data.contact ? `<p class="quiet">${escape(data.contact)}</p>` : ""}</div>${logo ? `<img class="logo" alt="Logo" src="${escape(logo)}">` : ""}</header>
    <h1>${text("收款凭证", "Payment Receipt")}</h1>${voided ? `<p class="void">${text("已作废", "Void")}</p>` : ""}
    <p class="quiet">${escape(number)} · ${escape(issuedDate)}</p>
    <div class="amount">${format(data.amount, data.currency || "CNY", data.digits ?? 2)}</div><p class="amount-label">${text("本次原始实收", "Original payment received")}</p>
    <dl>${field("客户", "Customer", data.customer)}${field("关联订单", "Order", data.order)}
    ${field("收款日期", "Received on", data.paidAt)}${field("付款方式", "Payment method", text(paymentMethods[method], englishMethods[method]))}
    ${field("收款用途", "For", data.project)}${BigInt(data.refunded) > 0n ? field("已退回原收款", "Refunded from this payment", orderAmount(data.refunded)) : ""}
    ${presentation.showTotals ? field("订单总金额", "Order total", orderAmount(data.total)) + field("累计净收款", "Net collected", orderAmount(data.collected)) + field("剩余待收", "Outstanding", orderAmount(data.outstanding)) : ""}</dl>
    ${data.note ? `<p class="quiet">${text("备注", "Note")} · ${escape(data.note)}</p>` : ""}
    ${presentation.showStamp && stamp ? `<img class="stamp" alt="${text("收款方签章", "Recipient stamp")}" src="${escape(stamp)}">` : ""}
    <p class="quiet">${text("本凭证仅用于确认收款，不作为法定税务发票。", "This document confirms receipt of payment and does not serve as a statutory tax invoice.")}</p></main>`;
}
