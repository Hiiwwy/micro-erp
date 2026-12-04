"use client";

import { useState } from "react";
import { saveProcurement } from "@/app/actions";
import { ActionForm, DateField, MoneyField, NoteField, UnitPriceField } from "./forms";

type Item = { description: string; unit: string; quantity: string; price: string };
type Draft = { id: string; supplier: string; project: string | null; purpose: "stock" | "project";
  date: string; freight: string; extra: string; note: string; items: Item[] };
const emptyItem = { description: "", unit: "件", quantity: "1", price: "" };

export function PurchaseDraftForm({ draft, date, suppliers, projects, requestKey, supplierId }: {
  draft?: Draft; date: string; suppliers: { id: string; name: string }[];
  projects: { id: string; name: string; number: string }[]; requestKey: string; supplierId?: string;
}) {
  const [purpose, setPurpose] = useState(draft?.purpose || "stock");
  const [rows, setRows] = useState((draft?.items || [emptyItem]).map((item, id) => ({ id, item })));
  const [next, setNext] = useState(rows.length);
  return <ActionForm action={saveProcurement} requestKey={requestKey} label="保存采购草稿">
    <input type="hidden" name="type" value="purchase_draft" /><input type="hidden" name="id" value={draft?.id || ""} />
    <label>供应商<select name="supplierId" defaultValue={draft?.supplier || supplierId || ""} required>
      <option value="">请选择</option>{suppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
    <div className="form-pair"><DateField date={date} initial={draft?.date} label="采购日期" />
      <label>采购用途<select name="purpose" value={purpose} onChange={(event) => setPurpose(event.currentTarget.value as Draft["purpose"])}>
        <option value="stock">库存备货</option><option value="project">项目采购</option></select></label></div>
    {purpose === "project" ? <label>关联订单<select name="orderId" defaultValue={draft?.project || ""} required>
      <option value="">请选择</option>{projects.map((row) => <option key={row.id} value={row.id}>{row.number} · {row.name}</option>)}</select></label>
      : <input type="hidden" name="orderId" value="" />}
    <fieldset className="stack order-fieldset"><legend>采购明细（CNY）</legend>
      {rows.map(({ id, item }, index) => <div key={id} className="stack">
        <label>物料 {index + 1}<input name="itemDescription" required maxLength={160} defaultValue={item.description} /></label>
        <div className="order-entry"><label>数量<input className="numeric-input" name="itemQuantity" required inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,6})?" defaultValue={item.quantity} /></label>
          <label>计量单位<input name="unitLabel" required maxLength={16} defaultValue={item.unit} /></label>
          <UnitPriceField name="itemPrice" label="采购单价" initial={item.price} />
          {rows.length > 1 && <button type="button" className="button secondary" onClick={() => setRows(rows.filter((row) => row.id !== id))}>移除</button>}</div>
      </div>)}
      <button className="button secondary" type="button" disabled={rows.length >= 40} onClick={() => { setRows([...rows, { id: next, item: emptyItem }]); setNext(next + 1); }}>添加物料</button>
    </fieldset>
    <div className="form-pair"><MoneyField name="freight" label="运费" initial={draft?.freight || "0.00"} /><MoneyField name="extra" label="其他采购费用" initial={draft?.extra || "0.00"} /></div>
    <NoteField note={draft?.note} />
  </ActionForm>;
}
