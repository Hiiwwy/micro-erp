"use client";

import Link from "next/link";
import { useState } from "react";

export type RecordOption = { id: string; label: string; owner?: string };

export function RecordChoice({ label, name, options, ownerName, optional = false }: {
  label: string; name: string; options: RecordOption[]; ownerName?: string; optional?: boolean;
}) {
  const [selected, setSelected] = useState("");
  return <><label>{label}<select name={name} value={selected} required={!optional} onChange={(event) => setSelected(event.currentTarget.value)}>
    <option value="">{options.length ? optional ? "暂不付款" : "请选择" : "暂无可选记录"}</option>
    {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
  </select></label>
    {ownerName && <input name={ownerName} type="hidden" value={options.find(({ id }) => id === selected)?.owner || ""} />}
  </>;
}

export function ReceiptChoice({ options }: { options: RecordOption[] }) {
  const [selected, setSelected] = useState("");
  return <div className="form-stack">
    <label>客户收款<select value={selected} onChange={(event) => setSelected(event.currentTarget.value)}>
      <option value="">{options.length ? "选择原收款" : "暂无已过账收款"}</option>
      {options.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
    </select></label>
    {selected ? <Link className="button primary" href={`/receipts/new/${selected}`}>预览收款凭证</Link>
      : <button className="button primary" type="button" disabled>预览收款凭证</button>}
  </div>;
}
