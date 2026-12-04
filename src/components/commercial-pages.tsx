import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { saveCommercial } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { commercialDraftHref, commercialMarkup, commercialSummary, documentTypes, type DocumentType } from "@/domain/commercial";
import { BusinessError, checkBusinessDate, today } from "@/domain/money";
import { formatAmount } from "@/domain/number-display";
import { receiptCss } from "@/domain/receipt-layout";
import { commercialDocument, commercialDocuments, commercialDraft, commercialLogo } from "@/modules/commercial";
import { ActionForm, Drawer, NoteField } from "./forms";
import { BusinessHeader } from "./order-pages";

export function CommercialList(sql: Sqlite) {
  const records = commercialDocuments(sql);
  return <section className="panel"><div className="section-heading"><h2>业务单据</h2></div>
    {records.length ? <div className="table-scroll"><table><thead><tr><th>单据</th><th>往来单位 / 来源</th><th>签发日期</th><th className="numeric">金额</th></tr></thead>
      <tbody>{records.map((doc) => {
        const { party, reference } = commercialSummary(doc.snapshot);
        return <tr key={doc.id}>
          <td><Link className="text-link mono" href={`/commercial/${doc.id}`}>{doc.number}</Link>
            <small>{documentTypes[doc.type]}{doc.voided_at ? " · 已作废" : doc.reversed ? " · 原付款已冲销" : ""}</small></td>
          <td>{party}<small>{reference}</small></td><td className="mono">{doc.issued_date}</td>
          <td className="numeric">{"total" in doc.snapshot ? formatAmount(BigInt(doc.snapshot.total), doc.snapshot.currency, doc.snapshot.digits) : "—"}</td>
        </tr>;
      })}</tbody></table></div> : <p className="empty">暂无已签发的业务单据。</p>}
  </section>;
}

function DocumentFrame({ html }: { html: string }) {
  return <iframe className="receipt-preview" title="商业单据预览" sandbox="allow-same-origin"
    srcDoc={`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${receiptCss}</style>${html}</html>`} />;
}

export function CommercialDraftPage(sql: Sqlite, sourceId: string, type: DocumentType, statementDate?: string) {
  const statement = type === "customer_statement";
  const todayDate = today();
  const selectedDate = statement ? statementDate ?? todayDate : undefined;
  let dateError = "";
  if (selectedDate !== undefined) {
    try {
      checkBusinessDate(selectedDate);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      dateError = error.message;
    }
  }
  let draft;
  try {
    draft = commercialDraft(sql, sourceId, type, dateError ? todayDate : selectedDate);
  } catch (error) {
    if (error instanceof BusinessError) notFound();
    throw error;
  }
  const { data, active } = draft;
  const { reference, party } = commercialSummary(data);
  return <>
    <BusinessHeader title={`生成${documentTypes[type]}`} intro={[reference, party].filter(Boolean).join(" · ")}><Link href={draft.returnHref} className="button secondary">{draft.returnLabel}</Link></BusinessHeader>
    {statement && <form className="panel panel-body filter table-filter" action={`/commercial/new/${sourceId}`}>
      <input type="hidden" name="type" value={type} />
      <label>截至日期 <input type="date" name="date" defaultValue={dateError ? todayDate : selectedDate} min="1900-01-01" max={todayDate} required /></label>
      <button className="button secondary" type="submit">更新预览</button>
      {dateError && <p className="feedback error" role="alert">{dateError}</p>}
    </form>}
    {dateError ? null : active ? <div className="panel panel-body stack">
        {draft.reversed && <p className="feedback error">原付款已冲销，请核对并作废原凭证。</p>}
        <Link className="text-link" href={`/commercial/${active.id}`}>{draft.reversed ? "查看原凭证" : "查看有效单据"} {active.number}</Link>
      </div> : draft.reversed ? <p className="feedback error">原付款已冲销，无法签发付款凭证。</p>
        : !data.studio ? <div className="panel panel-body"><Link className="text-link" href="/receipts">请先配置工作室名称</Link></div>
        : <div className="dashboard-grid receipt-grid">
          <DocumentFrame html={commercialMarkup(data, type, "未签发", today(), commercialLogo(sql, data))} />
          <section className="panel"><div className="section-heading"><h2>签发单据</h2></div><div className="panel-body">
            <ActionForm action={saveCommercial} requestKey={randomUUID()} label="正式签发">
              <input type="hidden" name="command" value="issue" /><input type="hidden" name="type" value={type} />
              <input type="hidden" name="sourceId" value={sourceId} /><input type="hidden" name="digest" value={draft.digest} />
              {statement && <input type="hidden" name="statementDate" value={selectedDate} />}
            </ActionForm>
          </div></section>
        </div>}
  </>;
}

export function CommercialSignedPage(sql: Sqlite, id: string) {
  const doc = commercialDocument(sql, id);
  if (!doc) notFound();
  const content = commercialMarkup(doc.snapshot, doc.type, doc.number, doc.issued_date, commercialLogo(sql, doc.snapshot), Boolean(doc.voided_at), doc.reversed);
  return <>
    <BusinessHeader title={doc.number} intro={`${documentTypes[doc.type]} · ${doc.voided_at ? "已作废" : "已签发"}`}>
      <Link href="/receipts" className="button secondary">返回单据中心</Link>
    </BusinessHeader>
    <div className="dashboard-grid receipt-grid">
      <DocumentFrame html={content} />
      <section className="panel"><div className="section-heading"><h2>单据操作</h2></div><div className="panel-body stack">
        {doc.reversed && <p className="feedback error">原付款已冲销，请核对凭证状态。</p>}
        <div className="order-widget"><a className="button secondary" href={`/commercial/${id}/export?format=pdf`}>下载 PDF</a>
          <a className="button secondary" href={`/commercial/${id}/export?format=png`}>下载 PNG</a></div>
        {doc.voided_at ? <><p className="feedback">已作废 · {doc.void_reason}</p>{!doc.reversed && <Link className="text-link" href={commercialDraftHref(doc.type, doc.sourceId, doc.statement_date)}>重新开具</Link>}</>
          : <Drawer label="作废单据" heading="作废单据" description="保留编号、原始快照和作废原因。">
            <ActionForm action={saveCommercial} requestKey={randomUUID()} label="确认作废" tone="danger">
              <input type="hidden" name="command" value="void" /><input type="hidden" name="id" value={id} /><NoteField label="作废原因" required />
            </ActionForm>
          </Drawer>}
      </div></section>
    </div>
  </>;
}
