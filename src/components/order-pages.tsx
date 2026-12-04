import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { notFound } from "next/navigation";
import { saveOrder, saveReceipt, saveRecognition } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { costLabels, paymentMethods, statusLabels, type OrderStatus } from "@/domain/orders";
import { commercialDraftHref } from "@/domain/commercial";
import { cnyEquivalent } from "@/domain/currency";
import { displayDecimal, formatAmount } from "@/domain/number-display";
import { money, today } from "@/domain/money";
import { cashAccounts } from "@/modules/funds";
import { currencies, rateAsOf } from "@/modules/currencies";
import { orderSettlementGain } from "@/modules/order-exchange";
import { listCustomers, listOrders, orderDetails, receivables, type Payment } from "@/modules/orders";
import { orderAttachments } from "@/modules/receipts";
import { grossMargin } from "@/modules/recognition";
import { ActionForm, CreateMenu, DateField, Drawer, MoneyField, NoteField, RateField, type CreateOption } from "./forms";
import { ListFilter, matchList } from "./list-filter";
import { SettlementFields } from "./settlement-fields";
import { NewOrder } from "./order-form";

type Customer = ReturnType<typeof listCustomers>[number];
type Detail = ReturnType<typeof orderDetails>;
type Account = { id: string; name: string };

const orderMoney = (order: { currency: string; digits: number }, value: bigint) => formatAmount(value, order.currency, order.digits);

function groupedAmounts<T extends { currency: string; digits: number }>(rows: T[], amount: (row: T) => bigint) {
  const totals = new Map<string, { digits: number; amount: bigint }>();
  for (const row of rows) totals.set(row.currency, { digits: row.digits, amount: (totals.get(row.currency)?.amount || 0n) + amount(row) });
  return [...totals].map(([code, value]) => formatAmount(value.amount, code, value.digits)).join(" · ") || money(0n);
}

export function BusinessHeader({ title, intro, children }: { title: string; intro: string; children?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1><p>{intro}</p></div>{children}</div>;
}

function Panel({ title, children, action, id }: { title: string; children: ReactNode; action?: ReactNode; id?: string }) {
  return <section id={id} className={id ? "panel scroll-target" : "panel"}><div className="section-heading"><h2>{title}</h2>{action}</div>{children}</section>;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

function table(headers: string[], rows: ReactNode, numeric: number[] = []) {
  return <div className="table-scroll"><table><thead><tr>{headers.map((header, index) => <th key={header} className={numeric.includes(index) ? "numeric" : undefined}>{header}</th>)}</tr></thead><tbody>{rows}</tbody></table></div>;
}

function OrdersTable({ rows }: { rows: ReturnType<typeof listOrders> }) {
  if (rows.length === 0) return <Empty>暂无订单。</Empty>;
  return table(["订单 / 项目", "客户", "状态", "合同金额", "净实收", "待收"], rows.map((row) => <tr key={row.id}>
    <td><Link className="text-link" href={`/orders/${row.id}`}>{row.name}</Link><small className="mono">{row.number}</small></td><td>{row.customer}</td>
    <td><span className="badge">{statusLabels[row.status]}</span><small>{row.collection}</small></td>
    <td className="numeric">{orderMoney(row, row.revision.total_minor)}</td><td className="numeric">{orderMoney(row, row.received)}</td>
    <td className="numeric">{row.confirmed_date ? orderMoney(row, row.outstanding) : "—"}</td></tr>), [3, 4, 5]);
}

export function ContactInputs({ contact: customer, nameLabel }: { contact?: Omit<Customer, "archived" | "id">; nameLabel: string }) {
  return <>
    <label>{nameLabel}<input name="name" maxLength={120} required defaultValue={customer?.name} /></label>
    <div className="form-pair"><label>联系人<input name="person" maxLength={120} defaultValue={customer?.person} /></label>
      <label>电话<input name="phone" type="tel" maxLength={120} defaultValue={customer?.phone} /></label></div>
    <div className="form-pair"><label>邮箱<input name="email" type="email" maxLength={120} defaultValue={customer?.email} /></label>
      <label>国家或地区<input name="region" maxLength={120} defaultValue={customer?.region} /></label></div>
    <label>联系地址<input name="address" maxLength={500} defaultValue={customer?.address} /></label>
    <div className="form-pair"><label>默认币种<select name="currency" defaultValue={customer?.currency || "CNY"}>
      {["CNY", "USD", "EUR", "JPY", "HKD"].map((currency) => <option key={currency}>{currency}</option>)}
    </select></label><label>付款条件<input name="terms" maxLength={120} defaultValue={customer?.terms} /></label></div>
    <NoteField note={customer?.note} />
  </>;
}

function CustomerFields({ customer }: { customer?: Customer }) {
  return <ActionForm action={saveOrder} requestKey={randomUUID()} label={customer ? "保存客户资料" : "创建客户"}>
    <input name="type" type="hidden" value={customer ? "edit_customer" : "new_customer"} />
    {customer && <input name="id" type="hidden" value={customer.id} />}
    <ContactInputs contact={customer} nameLabel="客户名称" />
  </ActionForm>;
}

export function newCustomerOption(): CreateOption {
  return { key: "customer", label: "新增客户", description: "填写客户资料与付款条件。", form: <CustomerFields /> };
}

export function newOrderOption(sql: Sqlite, customerId?: string): CreateOption {
  const customers = listCustomers(sql).filter((row) => !row.archived).map(({ id, name, currency }) => ({ id, name, currency }));
  return { key: "order", label: "新增订单", description: "填写合同明细与付款计划。", form: customers.length
    ? <NewOrder requestKey={randomUUID()} date={today()} customerId={customerId} customers={customers} currencies={currencies(sql)} />
    : <Empty><Link href="/customers" className="text-link">先创建一个客户</Link></Empty> };
}

export function Customers(sql: Sqlite, id?: string, query = "") {
  const customers = listCustomers(sql);
  const customer = customers.find((row) => row.id === id);
  if (id && !customer) notFound();
  const orders = customer ? listOrders(sql, customer.id) : [];
  const active = orders.filter(({ confirmed_date }) => confirmed_date);
  if (customer) return <><BusinessHeader title={customer.name} intro={`${customer.archived ? "已归档" : "正常"} · 默认币种 ${customer.currency}`}>
    <div className="order-widget"><Link href="/customers" className="button secondary">全部客户</Link>
      <Link href={commercialDraftHref("customer_statement", customer.id)} className="button secondary">生成对账单</Link>
      {!customer.archived && <CreateMenu options={[newOrderOption(sql, customer.id)]} />}</div>
  </BusinessHeader><div className="dashboard-grid accounts-grid">
    <div className="stack"><Panel title="客户交易"><dl className="facts compact">
      <div><dt>有效合同累计</dt><dd className="mono">{groupedAmounts(active, (row) => row.revision.total_minor)}</dd></div>
      <div><dt>净实收累计</dt><dd className="mono">{groupedAmounts(active, (row) => row.received)}</dd></div>
      <div><dt>待收余额</dt><dd className="mono">{groupedAmounts(active, (row) => row.outstanding)}</dd></div>
    </dl><OrdersTable rows={orders} /></Panel></div>
    <Panel title="客户资料"><div className="panel-body stack"><CustomerFields customer={customer} />
      <ActionForm action={saveOrder} requestKey={randomUUID()} tone="secondary" label={customer.archived ? "启用客户" : "归档客户"}>
        <input type="hidden" name="type" value="customer_status" /><input type="hidden" name="id" value={customer.id} />
        <input type="hidden" name="archived" value={customer.archived ? "no" : "yes"} />
      </ActionForm></div></Panel>
  </div></>;
  const rows = customers.filter((row) => matchList(query, row.name, row.person, row.email, row.phone, row.region));
  return <><BusinessHeader title="客户管理" intro="维护联系人、交易币种、付款条件与客户交易历史。"><CreateMenu options={[newCustomerOption()]} /></BusinessHeader>
    <Panel title="全部客户">
      <ListFilter path="/customers" query={query} label="按名称、联系人或地区筛选" />
      {rows.length ? table(["客户名称", "联系方式", "地区", "状态"], rows.map((row) => <tr key={row.id}>
        <td><Link className="text-link" href={`/customers?id=${row.id}`}>{row.name}</Link><small>{row.terms || row.currency}</small></td>
        <td>{row.person || "—"}<small>{row.email || row.phone}</small></td><td>{row.region || "—"}</td><td>{row.archived ? "已归档" : "启用"}</td></tr>)) : <Empty>暂无匹配的客户。</Empty>}
    </Panel></>;
}

export function Orders(sql: Sqlite, customerId?: string, choose = false, query = "") {
  const orders = listOrders(sql).filter((row) => matchList(query, row.name, row.number, row.customer, statusLabels[row.status]));
  return <><BusinessHeader title={choose ? "为订单登记收款" : "订单管理"} intro="跟踪合同、分期、项目费用和交付进度。">
    {choose ? <Link className="button secondary" href="/orders">全部订单</Link> : <CreateMenu options={[newOrderOption(sql, customerId)]} />}
  </BusinessHeader>
    <Panel title={choose ? "选择有效订单" : "全部订单"}>
      {!choose && <ListFilter path="/orders" query={query} label="按项目、订单编号或客户筛选" />}
      <OrdersTable rows={choose ? orders.filter((row) => row.confirmed_date && row.status !== "cancelled") : orders} />
    </Panel>
  </>;
}

const bucketLabels = { late: "已逾期", today: "今日到期", upcoming: "未到期", undated: "未设日期" } as const;

export function Receivables(sql: Sqlite) {
  const rows = receivables(sql);
  return <><BusinessHeader title="待收款" intro="按付款计划到期日组织有效订单的剩余应收。" /><div className="dashboard-grid">
    {Object.entries(bucketLabels).map(([key, label]) => {
      const due = rows.filter((row) => row.bucket === key);
      return <Panel key={key} title={label} action={<strong className="mono">{groupedAmounts(due, (row) => row.remaining)}</strong>}>
        {due.length ? table(["客户 / 订单", "分期 / 到期日", "待收"], due.map((row) => <tr key={row.id}>
          <td>{row.customer}<small><Link className="text-link" href={`/orders/${row.orderId}`}>{row.order}</Link></small></td>
          <td>{row.label}<small>{row.due_date || "未设日期"}</small></td><td className="numeric">{orderMoney(row, row.remaining)}</td></tr>), [2]) : <Empty>该分组暂无待收款。</Empty>}
      </Panel>;
    })}
  </div></>;
}

function AccountField({ accounts, optional = false }: { accounts: Account[]; optional?: boolean }) {
  return <label>{optional ? "资金账户（同时付款时选择）" : "资金账户"}<select name="accountId" required={!optional} defaultValue="">
    <option value="">{optional ? "仅确认费用，暂不付款" : "选择账户"}</option>{accounts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
  </select></label>;
}

function OrderForm({ order, command, label, children, danger = false }: { order: Detail; command: string; label: string; children: ReactNode; danger?: boolean }) {
  return <ActionForm action={saveOrder} requestKey={randomUUID()} label={label} tone={danger ? "danger" : undefined}>
    <input type="hidden" name="type" value={command} /><input type="hidden" name="id" value={order.id} />{children}
  </ActionForm>;
}

function PaymentForm({ order, accounts, codes, refund }: { order: Detail; accounts: ReturnType<typeof cashAccounts>; codes: ReturnType<typeof currencies>; refund?: Payment }) {
  return <OrderForm order={order} command={refund ? "order_refund" : "order_receipt"} label={refund ? "确认退款" : "确认收款"} danger={Boolean(refund)}>
    {refund ? <input type="hidden" name="paymentId" value={refund.id} /> : <label>优先核销分期<select name="scheduleId" defaultValue="">
      <option value="">按最早到期日自动核销</option>{order.plan.filter((row) => row.remaining > 0n).map((row) => <option key={row.id} value={row.id}>{row.label} · {orderMoney(order, row.remaining)}</option>)}
    </select></label>}
    <SettlementFields order={{ currency: order.currency, digits: order.digits }} accounts={accounts} currencies={codes} refund={Boolean(refund)} />
    <label>付款方式<select name="method" defaultValue={refund?.method || "bank"}>{Object.entries(paymentMethods).map(([key, text]) => <option value={key} key={key}>{text}</option>)}</select></label>
    <DateField date={today()} min={refund?.date || order.confirmed_date || order.business_date} />
    <NoteField required={Boolean(refund)} label={refund ? "退款原因" : "收款说明"} />
  </OrderForm>;
}

function progressActions(status: OrderStatus): OrderStatus[] {
  if (status === "draft") return ["pending", "confirmed"];
  if (status === "pending") return ["confirmed"];
  if (["confirmed", "purchasing", "production", "ready"].includes(status)) return ["purchasing", "production", "ready"].filter((value) => value !== status) as OrderStatus[];
  return status === "delivered" ? ["completed"] : [];
}

function RecognitionForm({ order, delivery, adjustment }: { order: Detail; delivery: Detail["deliveries"][number]; adjustment: boolean }) {
  const available = order.costs.map((cost) => {
    const effects = order.recognition.effects.filter((effect) => effect.cost_id === cost.id);
    const remaining = cost.amount_minor - effects.reduce((sum, effect) => sum + effect.amount_minor, 0n);
    const inBatch = effects.filter((effect) => effect.delivery_id === delivery.id).reduce((sum, effect) => sum + effect.amount_minor, 0n);
    return { ...cost, remaining, inBatch };
  }).filter((cost) => adjustment ? cost.remaining > 0n || cost.inBatch > 0n : cost.remaining > 0n && cost.business_date <= delivery.business_date);
  return <ActionForm action={saveRecognition} requestKey={randomUUID()} label={adjustment ? "登记更正" : "确认本批履约"}>
    <input type="hidden" name="type" value={adjustment ? "adjust_recognition" : "recognize_delivery"} />
    <input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="deliveryId" value={delivery.id} />
    {adjustment ? <DateField date={today()} label="更正入账日期" min={delivery.business_date} /> : <input type="hidden" name="date" value={delivery.business_date} />}
    <MoneyField label={`${adjustment ? "收入调整金额" : "本批对应合同金额"}（${order.currency}）`} digits={order.digits} optional={adjustment} />
    {!adjustment && order.currency !== "CNY" && <RateField label={`交付日汇率（1 ${order.currency} 折合人民币）`} />}
    {adjustment ? <label className="checkbox"><input name="reduceRevenue" type="checkbox" value="yes" />冲减收入</label>
      : delivery.is_final ? <p className="subtle">最终交付须确认剩余合同金额 {orderMoney(order, order.revision.total_minor - order.recognition.originalRevenue)}。</p> : null}
    {available.length > 0 && <fieldset className="stack order-fieldset"><legend>本批结转费用</legend>
      {available.map((cost) => <div key={cost.id} className="stack">
        <input type="hidden" name="costId" value={cost.id} />
        <MoneyField name={`costAmount-${cost.id}`} label={`${cost.inventory_issue_id ? "材料成本" : costLabels[cost.kind]} · ${cost.detail}`} optional />
        <p className="subtle">发生于 {cost.business_date} · 尚可结转 {money(cost.remaining)}{adjustment ? ` · 本批已结转 ${money(cost.inBatch)}` : ""}</p>
        {adjustment && cost.inBatch > 0n && <label className="checkbox"><input name={`costReduce-${cost.id}`} type="checkbox" value="yes" />冲减该项已结转成本</label>}
      </div>)}
    </fieldset>}
    <NoteField required label={adjustment ? "更正原因" : "本批金额和费用依据"} />
  </ActionForm>;
}

function OrderHistory({ label, children }: { label: string; children: ReactNode }) {
  return <details className="order-history">
    <summary><ChevronDown size={15} aria-hidden />{label}</summary>
    {children}
  </details>;
}

function RecognitionPanel({ order, canRecordDelivery }: { order: Detail; canRecordDelivery: boolean }) {
  const { revenue, cost, profit, events } = order.recognition;
  const currencyLabel = order.currency === "CNY" ? "" : "（CNY）";
  const figures = [
    { label: `已确认利润${currencyLabel}`, value: money(profit) },
    { label: "已确认收入", value: money(revenue) },
    { label: "已结转成本", value: money(cost) },
    { label: "毛利率", value: displayDecimal(grossMargin(profit, revenue)) },
  ];
  const deliveryAction = canRecordDelivery && <Drawer label="记录交付" heading="订单交付" tone="primary" description="登记实际交付批次与交付说明。">
    <OrderForm order={order} command="deliver_order" label="保存交付">
      <DateField date={today()} /><NoteField required label="交付说明" />
      <label className="checkbox"><input type="checkbox" name="final" value="yes" />这是最终交付</label>
    </OrderForm>
  </Drawer>;
  const isCancelled = order.status === "cancelled";
  const headers = ["交付批次", "确认状态", "本批收入", "本批成本", "操作"];
  return <div id="recognition" className="scroll-target"><Panel title="交付与履约" action={deliveryAction}>
    {events.length > 0 && <dl className="recognition-summary">{figures.map(({ label, value }) => <div key={label}>
      <dt>{label}</dt><dd className="mono">{value}</dd>
    </div>)}</dl>}
    {order.deliveries.length ? table(headers, order.deliveries.map((delivery) => {
      const entries = events.filter((event) => event.delivery_id === delivery.id);
      const confirmed = entries.some((event) => event.kind === "confirmation");
      const batchRevenue = entries.reduce((sum, event) => sum + event.revenue_minor, 0n);
      const batchCost = entries.reduce((sum, event) => sum + event.cost, 0n);
      return <tr key={delivery.id}>
        <td><span className="mono">{delivery.business_date}</span>{delivery.is_final ? " · 最终交付" : ""}<small>{delivery.detail}</small></td>
        <td><span className={`badge${confirmed ? " good" : ""}`}>{confirmed ? "已确认" : "待确认"}</span></td>
        <td className="numeric">{confirmed ? money(batchRevenue) : "—"}</td>
        <td className="numeric">{confirmed ? money(batchCost) : "—"}</td>
        <td><div className="order-widget">
          {!isCancelled && <Drawer label={confirmed ? "调整" : "确认本批"} heading={confirmed ? "调整批次收入或成本" : "确认本批交付"}
            description={confirmed ? "按实际更正日期入账，保留原确认记录。" : `按实际交付日 ${delivery.business_date} 入账。请填写该批收入，并指定实际发生费用的结转金额。`}>
            <RecognitionForm order={order} delivery={delivery} adjustment={confirmed} />
          </Drawer>}
          <Link className="text-link" href={commercialDraftHref("delivery_note", delivery.id)}>生成送货单</Link>
        </div></td>
      </tr>;
    }), [2, 3]) : <Empty>暂无交付记录。</Empty>}
    {events.length > 0 && <OrderHistory label="履约入账历史">
      {table(["入账日期", "记录 / 依据", "收入", "成本", "利润影响"], events.map((event) => <tr key={event.id}>
        <td className="mono">{event.business_date}</td>
        <td>{event.kind === "confirmation" ? "交付确认" : "后续调整"}<small>{event.note}</small></td>
        <td className="numeric">{money(event.revenue_minor)}</td><td className="numeric">{money(event.cost)}</td>
        <td className="numeric">{money(event.revenue_minor - event.cost)}</td>
      </tr>), [2, 3, 4])}
    </OrderHistory>}
  </Panel></div>;
}

function ContractPanel({ order }: { order: Detail }) {
  const statuses = progressActions(order.status);
  const options: CreateOption[] = [];
  const links = order.status === "cancelled" ? [] : [
    { href: `/commercial/new/${order.id}?type=quotation`, label: "生成报价单" },
    { href: `/commercial/new/${order.id}?type=proforma`, label: "生成形式发票" },
  ];
  if (statuses.length) options.push({
    key: "status", label: "变更状态", heading: "订单进度", description: "记录订单当前的业务状态。",
    form: <OrderForm order={order} command="order_status" label="更新状态">
      <label>目标状态<select name="status">{statuses.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select></label>
      <DateField date={today()} />
    </OrderForm>,
  });
  if (order.status !== "cancelled") options.push({
    key: "amend", label: "调整合同", heading: "修改合同金额", description: "变更保留原合同版本。价款差额从最后一期调整，核销调整保留来源。",
    form: <>
      <OrderForm order={order} command="amend_order" label="保存合同变更">
        <MoneyField label={`变更后的合同金额（${order.currency}）`} digits={order.digits} /><DateField date={today()} /><NoteField required label="变更原因" />
      </OrderForm>
      <div className="drawer-section"><OrderForm order={order} command="amend_order" label="确认取消订单" danger>
        <input type="hidden" name="amount" value="0" /><input type="hidden" name="cancel" value="yes" />
        <p className="subtle">取消后会关闭未履约合同金额。已收款转为待退，退款通过原收款另行登记。</p>
        <DateField date={today()} /><NoteField required label="取消原因" />
      </OrderForm></div>
    </>,
  });
  return <Panel title="合同明细" action={<CreateMenu label="更多操作" options={options} links={links} tone="secondary" alwaysMenu />}>
    <dl className="contract-summary">
      <div><dt>订单确认日</dt><dd className={order.confirmed_date ? "mono" : undefined}>{order.confirmed_date ?? "待确认"}</dd></div>
      {order.expected_date && <div><dt>预计交付</dt><dd className="mono">{order.expected_date}</dd></div>}
      {order.note && <div><dt>备注</dt><dd>{order.note}</dd></div>}
    </dl>
    {table(["明细", "数量", "单价", "金额"], order.items.map((row, index) => <tr key={index}>
      <td>{row.description}</td><td className="numeric">{displayDecimal(row.quantity.toString())}</td>
      <td className="numeric">{orderMoney(order, row.unit_minor)}</td><td className="numeric">{orderMoney(order, row.total_minor)}</td>
    </tr>), [1, 2, 3])}
    {order.revisions.length > 1 && <OrderHistory label="合同变更历史">
      {table(["版本日期", "金额", "变更原因"], order.revisions.map((revision) => <tr key={revision.id}>
        <td className="mono">{revision.business_date}</td><td className="numeric">{orderMoney(order, revision.total_minor)}</td><td>{revision.reason}</td>
      </tr>), [1])}
    </OrderHistory>}
  </Panel>;
}

export function OrderDetailsPage(sql: Sqlite, id: string) {
  if (!sql.prepare("SELECT 1 FROM orders WHERE id=?").get(id)) notFound();
  const order = orderDetails(sql, id);
  const attachments = orderAttachments(sql, id);
  const settlementAccounts = cashAccounts(sql);
  const accounts = settlementAccounts.filter((row) => row.currency === "CNY");
  const codes = currencies(sql);
  const estimate = rateAsOf(sql, order.currency);
  const settlementGain = orderSettlementGain(sql, id, today());
  const active = Boolean(order.confirmed_date) && order.status !== "cancelled";
  const expected = active && estimate && order.estimated_remaining_minor !== null
    ? order.recognition.revenue + cnyEquivalent(order.revision.total_minor - order.recognition.originalRevenue, order.digits, estimate.rate) - order.occurred - order.estimated_remaining_minor : null;
  return <><BusinessHeader title={order.name} intro={`${order.number} · ${order.customer} · ${statusLabels[order.status]}`}><div className="order-widget">
    <Link className="button secondary" href="/orders">返回订单</Link>
    {active && <Drawer label="登记收款" heading="客户收款" description="一次录入同步更新资金账户与对应付款计划。"><PaymentForm order={order} accounts={settlementAccounts} codes={codes} /></Drawer>}
  </div></BusinessHeader>
  <div className="stats">{[["合同金额", orderMoney(order, order.revision.total_minor)], ["累计核销（订单币）", orderMoney(order, order.received)],
    ["待收余额", orderMoney(order, order.outstanding)], ["项目现金净流入（CNY）", money(order.projectCash)]].map(([label, value]) =>
    <section className="panel stat" key={label}><p className="stat-label">{label}</p><div className="stat-number mono">{value}</div></section>)}</div>
  <div className="stack order-detail-stack"><Panel title="付款计划" id="payment-plans" action={<span className="badge good">{order.collection}</span>}>
    {table(["计划", "到期日", "计划金额", "已核销", "待收"], order.plan.map((row) => <tr key={row.id}><td>{row.label}</td><td>{row.due_date || "未设日期"}</td>
      <td className="numeric">{orderMoney(order, row.amount_minor)}</td><td className="numeric">{orderMoney(order, row.paid)}</td><td className="numeric">{orderMoney(order, row.remaining)}</td></tr>), [2,3,4])}
    {order.excess > 0n && <div className="panel-body"><p className="subtle">{order.status === "cancelled" ? "取消后待退还" : "超额收款"} <span className="mono">{orderMoney(order, order.excess)}</span></p></div>}
  </Panel>
  <Panel title="收款与退款">{order.payments.length ? table(["交易 / 日期", "类型", "账户", "核销金额", "账户净变动", "操作"], order.payments.map((payment) => {
    const accountDigits = codes.find((row) => row.code === payment.accountCurrency)?.digits ?? 2;
    const originalDigits = codes.find((row) => row.code === payment.originalCurrency)?.digits ?? 2;
    return <tr key={payment.id} id={`payment-${payment.id}`} className="scroll-target">
      <td className="mono">{payment.number}<small>{payment.date}</small></td>
      <td>{payment.original ? "订单退款" : "客户收款"}<small>{paymentMethods[payment.method]}</small></td><td>{payment.account}</td>
      <td className="numeric">{orderMoney(order, payment.original ? -payment.amount : payment.amount)}
        {payment.originalCurrency !== payment.accountCurrency && <small><span className="number-unit">实际支付</span> {formatAmount(payment.originalAmount, payment.originalCurrency, originalDigits)}</small>}</td>
      <td className="numeric">{formatAmount(payment.original ? -payment.accountAmount : payment.accountAmount - payment.fee, payment.accountCurrency, accountDigits, true)}
        {payment.fee > 0n && <small><span className="number-unit">手续费</span> {formatAmount(payment.fee, payment.accountCurrency, accountDigits)}</small>}</td>
      <td><div className="order-widget">{!payment.original && <Link className="button secondary" href={`/receipts/new/${payment.id}`}>收款凭证</Link>}
        {payment.refundable > 0n && <Drawer label="退款" heading={`退款 · ${payment.number}`} description={`该原收款最多还可退 ${orderMoney(order, payment.refundable)}。`}><PaymentForm order={order} accounts={settlementAccounts} codes={codes} refund={payment} /></Drawer>}</div></td>
    </tr>;
  }), [3, 4]) : <Empty>暂无收退款记录。</Empty>}</Panel>
  <div id="costs" className="scroll-target"><Panel title="项目费用和预计利润" action={active && <Drawer label="登记费用" heading="项目直接费用" description="已发生的 PCB、SMT 和物流费用可独立确认，也可同时付款。">
    <OrderForm order={order} command="project_cost" label="确认费用"><label>费用类型<select name="kind">{Object.entries(costLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <DateField date={today()} /><MoneyField /><AccountField accounts={accounts} optional /><NoteField required label="费用说明" />
    </OrderForm>
  </Drawer>}><dl className="facts compact"><div><dt>已发生项目成本</dt><dd className="mono">{money(order.occurred)}</dd></div>
    <div><dt>已付直接费用</dt><dd className="mono">{money(order.paid)}</dd></div><div><dt>待付直接费用</dt><dd className="mono">{money(order.direct - order.paid)}</dd></div>
    {order.purchasesPaid !== 0n && <div><dt>项目采购净付款</dt><dd className="mono">{money(order.purchasesPaid)}</dd></div>}
    <div><dt>预计剩余成本</dt><dd className="mono">{order.estimated_remaining_minor === null ? "未填写" : money(order.estimated_remaining_minor)}</dd></div>
    {(settlementGain !== 0n || order.currency !== "CNY") && <div><dt>订单结算汇兑损益</dt><dd className="mono">{money(settlementGain)}</dd></div>}
    <div><dt>预计最终利润{order.currency !== "CNY" ? "（剩余合同按参考汇率）" : ""}</dt><dd className="mono">{expected === null ? "待估算" : money(expected)}</dd></div></dl>
    {active && <div className="panel-body"><Drawer label="维护成本预测" heading="预计剩余成本" description="填写尚未发生的项目成本，留空表示未估算。">
      <OrderForm order={order} command="project_estimate" label="保存预测"><MoneyField optional /></OrderForm></Drawer></div>}
    {order.costs.length ? table(["费用 / 日期", "发生额", "已付", "尚未支付"], order.costs.map((cost) => <tr key={cost.id}>
      <td>{cost.inventory_issue_id ? "库存领料" : costLabels[cost.kind]}<small>{cost.business_date} · {cost.detail}</small></td><td className="numeric">{money(cost.amount_minor)}</td><td className="numeric">{cost.inventory_issue_id ? "—" : money(cost.paid)}</td>
      <td className="numeric">{cost.inventory_issue_id ? "—" : money(cost.amount_minor - cost.paid)} {!cost.inventory_issue_id && cost.paid < cost.amount_minor && <Drawer label="登记付款" heading="支付项目费用" description={cost.detail}>
        <OrderForm order={order} command="project_cost_pay" label="确认付款"><input type="hidden" name="costId" value={cost.id} /><AccountField accounts={accounts} /><MoneyField /><DateField date={today()} min={cost.business_date} /><NoteField /></OrderForm>
      </Drawer>}</td></tr>), [1,2,3]) : <Empty>暂无项目费用。</Empty>}
    {order.costPayments.length > 0 && table(["付款流水", "日期", "金额", "状态"], order.costPayments.map((row) => <tr key={row.id}>
      <td>{row.number}</td><td>{row.date}</td><td className="numeric">{money(row.kind === "reversal" ? -row.amount : row.amount)}</td>
      <td>{row.kind === "reversal" ? "冲销付款" : row.corrected ? "已冲销" : <Drawer label="冲销付款" heading={row.number} description="用于录入错误，保留原分录及说明。">
        <OrderForm order={order} command="project_cost_reverse" label="确认冲销" danger><input type="hidden" name="paymentId" value={row.id} /><DateField date={today()} min={row.date} /><NoteField required /></OrderForm>
      </Drawer>}</td></tr>), [2])}
    </Panel></div>
  <RecognitionPanel order={order} canRecordDelivery={active && !["delivered", "completed"].includes(order.status)} />
  <ContractPanel order={order} />
  <Panel title="项目附件" action={<Drawer label="上传附件" heading="项目附件" description="支持 PDF、PNG 和 JPEG，单个文件最多 1 MiB。">
    <ActionForm action={saveReceipt} requestKey={randomUUID()} label="上传附件">
      <input type="hidden" name="type" value="attach_order" /><input type="hidden" name="id" value={order.id} />
      <label>附件文件<input type="file" name="file" accept="application/pdf,image/png,image/jpeg" required /></label>
    </ActionForm>
  </Drawer>}>{attachments.length ? table(["附件", "类型", "大小"], attachments.map((file) => <tr key={file.id}>
    <td><a className="text-link" href={`/attachments/${file.id}`} download>{file.name}</a></td><td>{file.mime}</td><td>{file.size.toString()} B</td></tr>)) : <Empty>暂无附件。</Empty>}</Panel></div></>;
}
