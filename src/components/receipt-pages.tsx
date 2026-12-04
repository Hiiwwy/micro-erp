import { formatAmount } from "@/domain/number-display";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { saveReceipt } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { BusinessError, today } from "@/domain/money";
import { languages } from "@/domain/receipts";
import { getReceipt, listReceipts, receiptAssets, receiptDraft, studioProfile } from "@/modules/receipts";
import { ActionForm, Drawer, NoteField } from "./forms";
import { CommercialList } from "./commercial-pages";
import { BusinessHeader } from "./order-pages";
import { ConfigureReceipt, ReceiptPreview } from "./receipt-preview";

export function Receipts(sql: Sqlite) {
  const rows = listReceipts(sql);
  const profile = studioProfile(sql);
  return <><BusinessHeader title="单据中心" intro="查看已签发的凭证、报价单、形式发票和送货单。" />
    <div className="stack"><div className="dashboard-grid accounts-grid">
      <section className="panel"><div className="section-heading"><h2>收款凭证</h2></div>{rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>凭证编号 / 日期</th><th>客户</th><th className="numeric">实收</th><th>状态</th></tr></thead><tbody>
          {rows.map((row) => <tr key={row.id}><td><Link className="text-link" href={`/receipts/${row.id}`}>{row.number}</Link><small>{row.issued_date}</small></td>
            <td>{row.snapshot.customer}<small>{row.snapshot.order}</small></td><td className="numeric">{formatAmount(BigInt(row.snapshot.amount), row.snapshot.currency, row.snapshot.digits)}</td>
            <td>{row.voided_at ? "已作废" : row.refunded ? "原收款有退款，请复核" : "有效"}</td></tr>)}
        </tbody></table></div> : <p className="empty">暂无凭证。可从订单的收款记录签发。</p>}</section>
      <section className="panel"><div className="section-heading"><h2>工作室资料</h2></div><div className="panel-body">
        <ActionForm action={saveReceipt} requestKey={randomUUID()} label="保存工作室资料">
          <input type="hidden" name="type" value="studio_profile" />
          <label>工作室名称<input name="name" defaultValue={profile.name} required maxLength={120} /></label>
          <label>联系方式<input name="contact" defaultValue={profile.contact} maxLength={300} /></label>
          <label>LOGO（PNG 或 JPEG）<input type="file" name="logo" accept="image/png,image/jpeg" /></label>
          {profile.logo_id && <label className="checkbox"><input name="removeLogo" type="checkbox" value="yes" />清除当前 LOGO</label>}
          <label>电子签章（PNG 或 JPEG）<input type="file" name="stamp" accept="image/png,image/jpeg" /></label>
          {profile.stamp_id && <label className="checkbox"><input name="removeStamp" type="checkbox" value="yes" />清除当前电子签章</label>}
        </ActionForm>
      </div></section>
    </div>{CommercialList(sql)}</div></>;
}

export function DraftReceiptPage(sql: Sqlite, payment: string) {
  let draft;
  try {
    draft = receiptDraft(sql, payment);
  } catch (error) {
    if (error instanceof BusinessError) notFound();
    throw error;
  }
  const { logo, stamp } = receiptAssets(sql, draft.data);
  return <><BusinessHeader title="生成收款凭证" intro={`${draft.data.order} · ${draft.paymentNumber}`}>
    <Link className="button secondary" href={`/orders/${draft.orderId}`}>返回订单</Link></BusinessHeader>
    <div className="stack">{draft.refunded && <p className="feedback error">该收款已发生退款，正式签发前请检查实收和退款信息。</p>}
      {!draft.data.studio ? <section className="panel panel-body"><Link className="text-link" href="/receipts">请先配置工作室名称</Link></section>
        : draft.active ? <section className="panel panel-body"><Link className="text-link" href={`/receipts/${draft.active.id}`}>查看有效凭证 {draft.active.number}</Link></section>
          : <ConfigureReceipt sheet={{ data: draft.data, date: today(), number: "未签发", logo, stampImage: stamp }} stamp={draft.stamp} id={payment} requestKey={randomUUID()} />}
    </div></>;
}

export function SignedReceiptPage(sql: Sqlite, id: string) {
  const receipt = getReceipt(sql, id);
  if (!receipt) notFound();
  const { logo, stamp } = receiptAssets(sql, receipt.snapshot);
  return <><BusinessHeader title={receipt.number} intro={`${languages[receipt.language]} · ${receipt.voided_at ? "已作废" : "已签发"}`}>
    <Link className="button secondary" href="/receipts">返回单据中心</Link></BusinessHeader>
    <div className="stack">
      {Boolean(receipt.refunded) && <p className="feedback error">原收款已有退款，请复核此凭证是否需要作废或重开。</p>}
      {receipt.voided_at && <p className="feedback">作废原因 · {receipt.void_reason}</p>}
      <div className="order-widget"><a className="button primary" href={`/receipts/${id}/export?format=pdf`} download>下载 PDF</a>
        <a className="button secondary" href={`/receipts/${id}/export?format=png`} download>下载 PNG</a>
        <Link className="button secondary" href={`/orders/${receipt.order_id}#payment-${receipt.transaction_id}`}>查看原收款</Link>
        {receipt.voided_at ? <Link className="button secondary" href={`/receipts/new/${receipt.transaction_id}`}>重开凭证</Link>
          : <Drawer label="作废凭证" heading={receipt.number} description="原单据保留作废状态，收款流水保持。">
            <ActionForm action={saveReceipt} requestKey={randomUUID()} tone="danger" label="确认作废"><input type="hidden" name="type" value="void_receipt" />
              <input type="hidden" name="id" value={id} /><NoteField label="作废原因" required /></ActionForm></Drawer>}
      </div>
      <ReceiptPreview printable sheet={{ data: receipt.snapshot, date: receipt.issued_date, number: receipt.number, logo, stampImage: stamp, voided: Boolean(receipt.voided_at) }}
        presentation={{ language: receipt.language, showTotals: Boolean(receipt.show_totals), showStamp: Boolean(receipt.show_stamp) }} />
    </div></>;
}
