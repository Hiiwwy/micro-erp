"use client";

import { Dialog, DropdownMenu } from "radix-ui";
import { ChevronDown, Plus, X } from "lucide-react";
import Link from "next/link";
import { createContext, startTransition, useActionState, useContext, useRef, useState, type FormEvent, type ReactNode } from "react";
import { saveFunds, type FormResult } from "@/app/actions";
import type { Currency } from "@/domain/currency";
import { accountTypes, cashKinds } from "@/domain/funds";

type Action = (previous: FormResult, form: FormData) => Promise<FormResult>;
const CreateResult = createContext<((result: FormResult) => void) | null>(null);

function ResultLinks({ result }: { result: FormResult }) {
  return <>
    {result.href && <> · <Link className="text-link" href={result.href}>查看记录</Link></>}
    {result.receiptHref && <> · <Link className="text-link" href={result.receiptHref}>生成收款凭证</Link></>}
  </>;
}

export function ActionForm({ action = saveFunds, children, label = "确认保存", requestKey, tone }: {
  action?: Action; children: ReactNode; label?: string; requestKey?: string; tone?: "danger" | "secondary";
}) {
  const onCreated = useContext(CreateResult);
  const [state, dispatch, pending] = useActionState<FormResult, FormData>(async (previous, data) => {
    const result = await action(previous, data);
    if (result.success) onCreated?.(result);
    return result;
  }, {});
  const key = useRef(requestKey);
  const lastPayload = useRef<string | undefined>(undefined);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    if (requestKey) {
      const payload = JSON.stringify([...data].map(([name, value]) => [name, value instanceof File ? { name: value.name, size: value.size, modified: value.lastModified } : value]));
      if (state.success && lastPayload.current !== payload) key.current = crypto.randomUUID();
      lastPayload.current = payload;
    }
    if (key.current) data.set("requestKey", key.current);
    startTransition(() => dispatch(data));
  }

  return <form method="post" onSubmit={submit} className="form-stack" aria-busy={pending}>
    {children}
    <button className={`button ${tone || "primary"}`} type="submit" disabled={pending}>{pending ? "正在处理…" : label}</button>
    {state.error && <p role="alert" className="feedback error">{state.error}</p>}
    {state.success && <p role="status" className="feedback success">{state.success}<ResultLinks result={state} /></p>}
  </form>;
}

export function Drawer({ label, heading, description, children, tone = "secondary" }: {
  label: string; heading: string; description: string; children: ReactNode; tone?: "primary" | "secondary";
}) {
  return <Dialog.Root>
    <Dialog.Trigger asChild><button className={`button ${tone}`} type="button">{label}</button></Dialog.Trigger>
    <DrawerContent heading={heading} description={description}>{children}</DrawerContent>
  </Dialog.Root>;
}

function DrawerContent({ heading, description, children, onCloseAutoFocus }: {
  heading: string; description: string; children: ReactNode; onCloseAutoFocus?: (event: Event) => void;
}) {
  return <Dialog.Portal>
    <Dialog.Overlay className="drawer-overlay" />
    <Dialog.Content className="drawer" onCloseAutoFocus={onCloseAutoFocus}>
      <div className="drawer-heading"><div><Dialog.Title>{heading}</Dialog.Title><Dialog.Description>{description}</Dialog.Description></div>
        <Dialog.Close className="icon-button" aria-label="关闭"><X size={18} /></Dialog.Close></div>
      {children}
    </Dialog.Content>
  </Dialog.Portal>;
}

export type CreateOption = { key: string; label: string; description: string; form: ReactNode; heading?: string };
type MenuLink = { href: string; label: string };

export function CreateMenu({ options, label, alwaysMenu = false, links = [], tone = "primary" }: {
  options: CreateOption[]; label?: string; alwaysMenu?: boolean; links?: MenuLink[]; tone?: "primary" | "secondary";
}) {
  const [selected, setSelected] = useState<CreateOption>();
  const [feedback, setFeedback] = useState<FormResult>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const opening = useRef(false);
  const multiple = alwaysMenu || links.length > 0 || options.length > 1;
  if (!options.length && !links.length) return null;

  function open(option: CreateOption) {
    opening.current = multiple;
    setFeedback({});
    setSelected(option);
  }

  return <div className="create-control">
    <Dialog.Root open={Boolean(selected)} onOpenChange={(value) => { if (!value) setSelected(undefined); }}>
      {multiple ? <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild><button ref={trigger} className={`button ${tone}`} type="button">
          {tone === "primary" && <Plus size={15} />}{label ?? "新增"}<ChevronDown size={13} />
        </button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={5} className="menu-popover create-popover"
            onCloseAutoFocus={(event) => { if (opening.current) { event.preventDefault(); opening.current = false; } }}>
            {links.map((link) => <DropdownMenu.Item key={link.href} className="create-menu-item" asChild>
              <Link href={link.href}>{link.label}</Link>
            </DropdownMenu.Item>)}
            {options.map((option) => <DropdownMenu.Item key={option.key} className="create-menu-item" onSelect={() => open(option)}>{option.label}</DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root> : <button ref={trigger} className={`button ${tone}`} type="button" onClick={() => open(options[0])}>
        <Plus size={15} />{label ?? options[0].label}
      </button>}
      {selected && <DrawerContent heading={selected.heading ?? selected.label} description={selected.description}
        onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}>
        <CreateResult.Provider value={(result) => { setSelected(undefined); setFeedback(result); }}>{selected.form}</CreateResult.Provider>
      </DrawerContent>}
    </Dialog.Root>
    {feedback.success && <div className="feedback success create-feedback" role="status">
      <span>{feedback.success}<ResultLinks result={feedback} /></span>
      <button type="button" className="icon-button" aria-label="关闭反馈" onClick={() => setFeedback({})}><X size={15} /></button>
    </div>}
  </div>;
}

type AccountOption = { id: string; name: string; currency: string; digits: number };
type CategoryOption = { id: string; name: string; direction: "in" | "out" };

export function MoneyField({ name = "amount", label = "金额（CNY）", optional = false, opening = false, initial, digits = 2 }: {
  name?: string; label?: string; optional?: boolean; opening?: boolean; initial?: string; digits?: number;
}) {
  const placeholder = digits ? `0.${"0".repeat(digits)}` : "0";
  return <label>{label}<input className="numeric-input" name={name} type="text" inputMode={digits ? "decimal" : "numeric"} required={!optional} maxLength={20}
    pattern={digits ? `[0-9]+([.][0-9]{1,${digits}})?` : "[0-9]+"} placeholder={placeholder} defaultValue={initial ?? (opening ? placeholder : undefined)} /></label>;
}

export function RateField({ name = "rate", label, required = false }: { name?: string; label: string; required?: boolean }) {
  return <label>{label}<input className="numeric-input" name={name} inputMode="decimal" pattern="[0-9]{1,10}([.][0-9]{1,12})?" maxLength={23}
    required={required} placeholder={required ? "如 7.20" : "留空使用业务日汇率"} /></label>;
}

export function QuantityField({ label = "数量", name = "quantity", initial }: { label?: string; name?: string; initial?: string }) {
  return <label>{label}<input className="numeric-input" name={name} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,6})?" required defaultValue={initial} /></label>;
}

export function UnitPriceField({ label, name = "amount", initial }: { label: string; name?: string; initial?: string }) {
  return <label>{label}<input className="numeric-input" name={name} inputMode="decimal" pattern="[0-9]{1,17}([.][0-9]{1,6})?" maxLength={24} required defaultValue={initial} /></label>;
}

export function DateField({ date, label = "业务日期", min, initial }: { date: string; label?: string; min?: string; initial?: string }) {
  return <label>{label}<input type="date" name="date" defaultValue={initial ?? date} max={date} min={min} required /></label>;
}

export function NoteField({ required = false, label = "备注", note }: { required?: boolean; label?: string; note?: string }) {
  return <label>{label}<textarea name="note" rows={3} maxLength={500} minLength={required ? 2 : undefined} required={required} defaultValue={note} /></label>;
}

export function NewAccount({ requestKey, date, currencies }: { requestKey: string; date: string; currencies: Currency[] }) {
  const [code, setCurrency] = useState("CNY");
  const digits = currencies.find((row) => row.code === code)?.digits ?? 2;
  return <ActionForm requestKey={requestKey} label="创建账户">
    <input type="hidden" name="type" value="create_account" />
    <label>账户名称<input name="name" required maxLength={70} placeholder="如工作室银行卡" /></label>
    <label>账户类型<select name="accountType">{Object.entries(accountTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>币种<select name="currency" value={code} onChange={(event) => setCurrency(event.currentTarget.value)}>
      {currencies.map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
    </select></label>
    <DateField date={date} label="期初日期" />
    <MoneyField key={code} label={`期初余额（${code}）`} digits={digits} opening />
    {code !== "CNY" && <RateField label={`期初汇率（1 ${code} 折合人民币）`} />}
    <NoteField />
  </ActionForm>;
}

export function EditAccount({ requestKey, account }: { requestKey: string; account: { id: string; name: string; type: string; note: string } }) {
  return <ActionForm requestKey={requestKey} label="保存账户资料" tone="secondary">
    <input type="hidden" name="type" value="edit_account" /><input type="hidden" name="id" value={account.id} />
    <label>账户名称<input name="name" required maxLength={70} defaultValue={account.name} /></label>
    <label>账户类型<select name="accountType" defaultValue={account.type}>{Object.entries(accountTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <NoteField note={account.note} />
  </ActionForm>;
}

export function NewCash({ requestKey, date, accounts, categories, initialKind, exchangeOnly = false }: {
  requestKey: string; date: string; accounts: AccountOption[]; categories: CategoryOption[]; initialKind: keyof typeof cashKinds; exchangeOnly?: boolean;
}) {
  const [kind, setKind] = useState(initialKind);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const selected = accounts.find((row) => row.id === source);
  const receiving = accounts.find((row) => row.id === target);
  const currency = selected?.currency || "CNY";
  const transfer = kind === "transfer";
  const exchange = Boolean(transfer && selected && receiving && receiving.currency !== currency);
  const categoryAllowed = ["income", "expense", "other_in", "other_out"].includes(kind);
  const categoryRequired = kind === "income" || kind === "expense";
  const direction = kind === "income" || kind === "other_in" ? "in" : "out";

  return <ActionForm requestKey={requestKey} label="确认过账">
    <input type="hidden" name="type" value="post_cash" />
    {exchangeOnly ? <input type="hidden" name="kind" value="transfer" /> : <label>业务类型<select name="kind" value={kind} onChange={(event) => { setKind(event.currentTarget.value as keyof typeof cashKinds); setTarget(""); }}>
      {Object.entries(cashKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>}
    {kind === "income" && <p className="subtle">使用此类别时会同时确认经营收入。客户预收款请选择「其他入金」。</p>}
    <label>{transfer ? "转出账户" : "资金账户"}<select name="accountId" value={source} onChange={(event) => { setSource(event.currentTarget.value); setTarget(""); }} required>
      <option value="">请选择账户</option>{accounts.map(({ id, name, currency }) => <option key={id} value={id}>{name}{currency !== "CNY" ? ` · ${currency}` : ""}</option>)}
    </select></label>
    {transfer ? <label>转入账户<select name="targetId" required value={target} onChange={(event) => setTarget(event.currentTarget.value)}>
      <option value="">请选择账户</option>{accounts.filter((row) => row.id !== source && (!exchangeOnly || !selected || row.currency !== currency)).map(({ id, name, currency }) => <option key={id} value={id}>{name}{currency !== "CNY" ? ` · ${currency}` : ""}</option>)}
    </select></label> : <input type="hidden" name="targetId" value="" />}
    {categoryAllowed ? <label>业务分类<select name="categoryId" key={kind} required={categoryRequired} defaultValue="">
      <option value="">{categoryRequired ? "请选择分类" : "可选择分类"}</option>
      {categories.filter((item) => item.direction === direction).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label> : <input type="hidden" name="categoryId" value="" />}
    <div className="form-pair"><MoneyField label={`${transfer ? "转出本金" : "金额"}（${currency}）`} digits={selected?.digits} />
      <MoneyField name="fee" label={`手续费（${currency}，可选）`} digits={selected?.digits} optional /></div>
    {currency !== "CNY" && <RateField label={`交易汇率（1 ${currency} 折合人民币）`} />}
    {exchange && receiving && <>
      <MoneyField name="targetAmount" label={`实际转入本金（${receiving.currency}）`} digits={receiving.digits} />
      {receiving.currency !== "CNY" && <RateField name="targetRate" label={`转入汇率（1 ${receiving.currency} 折合人民币）`} />}
    </>}

    <DateField date={date} />
    <NoteField />
  </ActionForm>;
}
