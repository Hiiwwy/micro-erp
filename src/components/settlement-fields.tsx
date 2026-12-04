"use client";

import { useState } from "react";
import type { Currency } from "@/domain/currency";
import { MoneyField, RateField } from "./forms";

type Account = { id: string; name: string; currency: string; digits: number };
type OrderCurrency = { currency: string; digits: number };
type Choice = OrderCurrency & { id: string; owner?: string; label: string };

export function SettlementFields({ order, accounts, currencies, refund }: {
  order: OrderCurrency; accounts: Account[]; currencies: Currency[]; refund?: boolean;
}) {
  const [accountId, setAccountId] = useState("");
  const [paidCurrency, setPaidCurrency] = useState("");
  const account = accounts.find((row) => row.id === accountId);
  const third = currencies.find((row) => row.code === paidCurrency);
  return <>
    <label>资金账户<select name="accountId" value={accountId} required onChange={(event) => { setAccountId(event.currentTarget.value); setPaidCurrency(""); }}>
      <option value="">选择账户</option>
      {accounts.map((row) => <option key={row.id} value={row.id}>{row.name}{row.currency !== "CNY" ? ` · ${row.currency}` : ""}</option>)}
    </select></label>
    <MoneyField label={`${refund ? "退回核销额" : "核销金额"}（${order.currency}）`} digits={order.digits} />
    {account && account.currency !== order.currency && <MoneyField name="accountAmount" label={`${refund ? "账户支出金额" : "账户毛收金额"}（${account.currency}）`} digits={account.digits} />}
    {!refund && account && <MoneyField name="fee" label={`平台从到账扣除的手续费（${account.currency}，可选）`} optional digits={account.digits} />}
    {account && account.currency !== "CNY" && <RateField label={`实际交易汇率（1 ${account.currency} 折合人民币）`} />}
    {account && <details>
      <summary className="subtle">{refund ? "实际退款币种与扣款账户不同" : "客户实际支付币种与到账账户不同"}</summary>
      <div className="form-stack">
        <label>实际支付币种<select name="paidCurrency" value={paidCurrency} onChange={(event) => setPaidCurrency(event.currentTarget.value)}>
          <option value="">与资金账户相同</option>
          {currencies.filter((row) => row.code !== account.currency).map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
        </select></label>
        {third && <MoneyField name="paidAmount" label={`实际支付金额（${third.code}）`} digits={third.digits} />}
      </div>
    </details>}
  </>;
}

export function QuickSettlementFields({ options, accounts, currencies, refund }: {
  options: Choice[]; accounts: Account[]; currencies: Currency[]; refund?: boolean;
}) {
  const [selected, setSelected] = useState("");
  const order = options.find((row) => row.id === selected);
  return <>
    <label>{refund ? "原收款" : "订单"}<select name={refund ? "paymentId" : "id"} required value={selected}
      onChange={(event) => setSelected(event.currentTarget.value)}>
      <option value="">{options.length ? "请选择" : "暂无可选记录"}</option>
      {options.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
    </select></label>
    {refund && <input name="id" type="hidden" value={order?.owner || ""} />}
    <SettlementFields key={selected} order={order || { currency: "CNY", digits: 2 }} accounts={accounts} currencies={currencies} refund={refund} />
  </>;
}
