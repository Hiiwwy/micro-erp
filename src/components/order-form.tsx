"use client";

import { useState } from "react";
import type { Currency } from "@/domain/currency";
import { saveOrder } from "@/app/actions";
import { ActionForm, DateField, MoneyField, NoteField } from "./forms";

export function NewOrder({ requestKey, date, customerId, customers, currencies }: {
  requestKey: string; date: string; customerId?: string; customers: { id: string; name: string; currency: string }[]; currencies: Currency[];
}) {
  const [code, setCurrency] = useState(customers.find((row) => row.id === customerId)?.currency || "CNY");
  const digits = currencies.find((row) => row.code === code)?.digits ?? 2;
  const [items, setItems] = useState([0]);
  const [plans, setPlans] = useState<number[]>([]);
  const [nextId, setNextId] = useState(1);

  function addRow(group: "item" | "plan") {
    if (group === "item") setItems([...items, nextId]);
    else setPlans([...plans, nextId]);
    setNextId(nextId + 1);
  }

  return <ActionForm action={saveOrder} requestKey={requestKey} label="保存订单">
    <input type="hidden" name="type" value="create_order" />
    <label>项目名称<input name="name" required maxLength={120} /></label>
    <label>客户<select name="customerId" required defaultValue={customerId || ""} onChange={(event) => setCurrency(customers.find((row) => row.id === event.currentTarget.value)?.currency || "CNY")}><option value="">选择客户</option>
      {customers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
    <label>订单币种<select name="currency" value={code} onChange={(event) => setCurrency(event.currentTarget.value)}>
      {currencies.map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
    </select></label>
    <div className="form-pair"><DateField date={date} label="订单日期" /><label>预计交付日期<input type="date" name="expected" /></label></div>
    <fieldset className="stack order-fieldset"><legend>订单明细（{code}）</legend>
      {items.map((key, index) => <div className="order-entry" key={key}>
        <label>明细 {index + 1}<input name="itemDescription" required maxLength={120} /></label>
        <label>数量<input className="numeric-input" name="itemQuantity" type="number" min="1" max="9999999999" step="1" required defaultValue="1" /></label>
        <MoneyField name="itemUnit" label="单价" digits={digits} />
        {items.length > 1 && <button className="button secondary" type="button" onClick={() => setItems(items.filter((row) => row !== key))}>移除</button>}
      </div>)}
      <button className="button secondary" type="button" disabled={items.length >= 40} onClick={() => addRow("item")}>添加明细</button>
    </fieldset>
    <fieldset className="stack order-fieldset"><legend>付款计划</legend>
      <p className="subtle">各分期合计须等于合同金额。留空会建立一项无到期日的全款计划。</p>
      {plans.map((key, index) => <div className="order-entry" key={key}>
        <label>分期 {index + 1}<input name="planLabel" placeholder="如定金、尾款" required maxLength={120} /></label>
        <label>到期日<input type="date" name="planDue" /></label>
        <MoneyField name="planAmount" label="计划金额" digits={digits} />
        <button className="button secondary" type="button" onClick={() => setPlans(plans.filter((row) => row !== key))}>移除</button>
      </div>)}
      <button className="button secondary" type="button" disabled={plans.length >= 20} onClick={() => addRow("plan")}>添加分期</button>
    </fieldset>
    <NoteField />
    <label className="checkbox"><input type="checkbox" name="confirm" value="yes" />保存为已确认订单</label>
  </ActionForm>;
}
