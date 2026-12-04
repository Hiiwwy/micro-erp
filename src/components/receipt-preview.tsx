"use client";

import { useRef, useState } from "react";
import { saveReceipt } from "@/app/actions";
import { receiptCss, receiptMarkup } from "@/domain/receipt-layout";
import { languages, type Language, type ReceiptData, type ReceiptPresentation } from "@/domain/receipts";
import { ActionForm } from "./forms";

type Sheet = { data: ReceiptData; date: string; number: string; logo?: string; stampImage?: string; voided?: boolean };

export function ReceiptPreview({ sheet, presentation, printable = false }: { sheet: Sheet; presentation: ReceiptPresentation; printable?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const markup = receiptMarkup({ ...sheet, issuedDate: sheet.date, stamp: sheet.stampImage, presentation });
  return <div className="stack">
    {printable && <button className="button secondary" type="button" onClick={() => frame.current?.contentWindow?.print()}>浏览器打印</button>}
    <iframe className="receipt-preview" ref={frame} title="收款凭证预览" sandbox="allow-same-origin allow-modals"
      srcDoc={`<!doctype html><html><meta charset="utf-8"><style>${receiptCss}</style>${markup}</html>`} />
  </div>;
}

export function ConfigureReceipt({ sheet, stamp, id, requestKey }: { sheet: Sheet; stamp: string; id: string; requestKey: string }) {
  const [language, setLanguage] = useState<Language>("zh");
  const [showTotals, setShowTotals] = useState(true);
  const [showStamp, setShowStamp] = useState(Boolean(sheet.stampImage));
  return <div className="dashboard-grid receipt-grid">
    <ReceiptPreview sheet={sheet} presentation={{ language, showTotals, showStamp }} />
    <section className="panel"><div className="section-heading"><h2>签发设置</h2></div><div className="panel-body">
      <ActionForm action={saveReceipt} requestKey={requestKey} label="正式签发">
        <input type="hidden" name="type" value="issue_receipt" /><input type="hidden" name="id" value={id} /><input type="hidden" name="stamp" value={stamp} />
        <label>凭证语言<select name="language" value={language} onChange={(event) => setLanguage(event.currentTarget.value as Language)}>
          {Object.entries(languages).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></label>
        <label className="checkbox"><input name="showTotals" type="checkbox" value="yes" checked={showTotals} onChange={(event) => setShowTotals(event.currentTarget.checked)} />显示订单收款进度</label>
        {sheet.stampImage && <label className="checkbox"><input type="checkbox" name="showStamp" value="yes" checked={showStamp} onChange={(event) => setShowStamp(event.currentTarget.checked)} />显示电子签章</label>}
      </ActionForm>
    </div></section>
  </div>;
}
