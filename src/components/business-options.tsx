import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import Link from "next/link";
import { saveInventory, saveOrder, savePurchaseLedger } from "@/app/actions";
import { withDatabase, type Sqlite } from "@/db/database";
import { cashKinds } from "@/domain/funds";
import { today } from "@/domain/money";
import { costLabels, paymentMethods } from "@/domain/orders";
import { displayDecimal, formatAmount } from "@/domain/number-display";
import { quantityText } from "@/domain/quantity";
import { currencies } from "@/modules/currencies";
import { cashAccounts, listCategories } from "@/modules/funds";
import { listOrders } from "@/modules/orders";
import { availableProjects, listPurchases, listSuppliers } from "@/modules/procurement";
import { ActionForm, DateField, MoneyField, NewAccount, NewCash, NoteField, QuantityField, type CreateOption } from "./forms";
import { Frame } from "./frame";
import { newMaterialOption } from "./inventory-pages";
import { newCustomerOption, newOrderOption } from "./order-pages";
import { newPurchaseOption, newSupplierOptions } from "./procurement-pages";
import { QuickSettlementFields } from "./settlement-fields";
import { RecordChoice, ReceiptChoice, type RecordOption } from "./record-choice";

export function newAccountOption(sql: Sqlite): CreateOption {
  return { key: "account", label: "新增账户", description: "设置资金账户的期初余额。", form: <NewAccount requestKey={randomUUID()} date={today()} currencies={currencies(sql)} /> };
}

export function newCategoryOption(): CreateOption {
  return { key: "category", label: "新增分类", description: "设置资金收支分类。", form:
    <ActionForm requestKey={randomUUID()} label="创建分类">
      <input name="type" type="hidden" value="create_category" />
      <label>分类名称<input name="name" required maxLength={70} /></label>
      <label>资金方向<select name="direction"><option value="out">流出</option><option value="in">流入</option></select></label>
    </ActionForm> };
}

export function cashOptions(sql: Sqlite): CreateOption[] {
  const accounts = cashAccounts(sql);
  const categories = listCategories(sql).filter((row) => row.status === "active");
  const options: CreateOption[] = (Object.keys(cashKinds) as (keyof typeof cashKinds)[]).map((key) => ({
    key, label: key === "expense" ? "日常支出" : cashKinds[key], description: "登记实际账户变动。",
    form: accounts.length
      ? <NewCash requestKey={randomUUID()} date={today()} accounts={accounts} categories={categories} initialKind={key} />
      : <p className="empty"><Link className="text-link" href="/accounts">请先创建资金账户</Link></p>,
  }));
  options.push({ key: "exchange", label: "货币兑换", description: "登记原币转出、目标币实际转入和手续费。", form:
    new Set(accounts.map((row) => row.currency)).size > 1
      ? <NewCash requestKey={randomUUID()} date={today()} accounts={accounts} categories={categories} initialKind="transfer" exchangeOnly />
      : <p className="empty"><Link className="text-link" href="/accounts">请先创建不同币种的资金账户</Link></p> });
  return options;
}

function AccountSelect({ accounts, optional = false }: { accounts: RecordOption[]; optional?: boolean }) {
  return <RecordChoice label={optional ? "付款账户（可选）" : "资金账户"} name="accountId" options={accounts} optional={optional} />;
}

function QuickForm({ action, type, label, children, reason = false }: {
  action: typeof saveOrder; type: string; label: string; children: ReactNode; reason?: boolean;
}) {
  return <ActionForm action={action} requestKey={randomUUID()} label={label}>
    <input type="hidden" name="type" value={type} />{children}<DateField date={today()} /><NoteField label="业务说明" required={reason} />
  </ActionForm>;
}

function quickOptions(sql: Sqlite): CreateOption[] {
  const settlementAccounts = cashAccounts(sql);
  const codes = currencies(sql);
  const accounts = settlementAccounts.filter((row) => row.currency === "CNY").map((row) => ({ id: row.id, label: row.name }));
  const projects = availableProjects(sql).map((row) => ({ id: row.id, label: `${row.number} · ${row.name}` }));
  const orders = listOrders(sql).filter((row) => row.confirmed_date && row.status !== "cancelled");
  const receivableOrders = orders.filter((row) => row.outstanding > 0n).map((row) => ({ id: row.id, currency: row.currency, digits: row.digits, label: `${row.number} · ${row.name} · ${formatAmount(row.outstanding, row.currency, row.digits)}` }));
  const purchases = listPurchases(sql).filter((row) => row.status === "confirmed").map((row) => ({ id: row.id, label: `${row.number} · ${row.supplier}` }));
  const materials = sql.prepare<[], RecordOption>("SELECT id,sku || ' · ' || name AS label FROM materials WHERE archived=0 ORDER BY sku").all();
  const originalReceipts = sql.prepare<[], { id: string; owner: string; label: string; currency: string; precision: bigint }>(`
    SELECT t.id,p.order_id AS owner,t.number || ' · ' || o.name AS label,o.currency,c.minor_digits AS precision
    FROM order_payments p JOIN transactions t ON t.id=p.transaction_id JOIN orders o ON o.id=p.order_id
    JOIN currencies c ON c.code=o.currency WHERE p.original_payment_id IS NULL ORDER BY t.business_date DESC,t.seq DESC
  `).all().map((row) => ({ ...row, digits: Number(row.precision) }));
  const refunded = sql.prepare<[], { id: string }>(`
    SELECT original.id FROM transactions original JOIN order_payments p ON p.original_payment_id=original.id
    JOIN transactions refund ON refund.id=p.transaction_id
    LEFT JOIN order_settlement_terms credit ON credit.transaction_id=refund.id LEFT JOIN order_settlement_terms debit ON debit.transaction_id=original.id
    GROUP BY original.id HAVING SUM(COALESCE(credit.order_minor,refund.original_minor))>=COALESCE(debit.order_minor,original.original_minor)
  `).all();
  const fullyRefunded = new Set(refunded.map(({ id }) => id));
  const returnable = sql.prepare<[], { id: string; owner: string; name: string; business_date: string; remaining: bigint; unit: string }>(`
    SELECT m.id,m.material_id AS owner,a.name,m.business_date,a.unit,
      -m.quantity_micro-COALESCE((SELECT SUM(r.quantity_micro) FROM inventory_movements r WHERE r.original_id=m.id AND r.kind='return'),0) AS remaining
    FROM inventory_movements m JOIN materials a ON a.id=m.material_id WHERE m.kind='issue' AND a.archived=0
    ORDER BY m.business_date DESC,m.seq DESC
  `).all().filter((row) => row.remaining > 0n).map((row) => ({
    ...row, label: `${row.name} · ${row.business_date} · 可退 ${displayDecimal(quantityText(row.remaining))} ${row.unit}`,
  }));
  const incoming = sql.prepare<[], { id: string; owner: string; label: string }>(`
    SELECT i.id,i.purchase_id AS owner,p.number || ' · ' || i.description AS label
    FROM purchase_items i JOIN purchase_orders p ON p.id=i.purchase_id
    WHERE p.status='confirmed' AND i.quantity_micro>COALESCE((SELECT SUM(r.quantity_micro) FROM purchase_receipts r WHERE r.item_id=i.id),0)
    ORDER BY p.business_date DESC,p.number DESC
  `).all();
  const dueIn = sql.prepare<[], { id: string; owner: string; label: string }>(`
    SELECT r.id,i.purchase_id AS owner,p.number || ' · ' || i.description || ' · ' || r.business_date AS label
    FROM purchase_receipts r JOIN purchase_items i ON i.id=r.item_id JOIN purchase_orders p ON p.id=i.purchase_id
    WHERE p.status='confirmed' AND r.quantity_micro>COALESCE((SELECT SUM(m.quantity_micro) FROM inventory_movements m WHERE m.receipt_id=r.id AND m.kind='purchase_in'),0)
    ORDER BY r.business_date DESC,r.id
  `).all();
  const method = <label>付款方式<select name="method">{Object.entries(paymentMethods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>;
  const section = (key: string, label: string, description: string, form: ReactNode): CreateOption => ({ key, label, description, form });
  return [
    section("receipt", "客户收款", "按最早到期的未结分期核销。", <QuickForm action={saveOrder} type="order_receipt" label="确认收款">
      <QuickSettlementFields options={receivableOrders} accounts={settlementAccounts} currencies={codes} /><input type="hidden" name="scheduleId" value="" />{method}
    </QuickForm>),
    section("refund", "订单退款", "选择原收款，并登记实际退回金额。", <QuickForm action={saveOrder} type="order_refund" label="确认退款" reason>
      <QuickSettlementFields options={originalReceipts.filter((row) => !fullyRefunded.has(row.id))} accounts={settlementAccounts} currencies={codes} refund />{method}
    </QuickForm>),
    section("voucher", "生成收款凭证", "选择已过账收款，继续预览和签发凭证。", <ReceiptChoice options={originalReceipts} />),
    section("purchase-pay", "供应商付款", "登记实际采购付款。", <QuickForm action={savePurchaseLedger} type="purchase_pay" label="确认付款">
      <RecordChoice label="采购单" name="id" options={purchases} /><AccountSelect accounts={accounts} /><MoneyField />
    </QuickForm>),
    section("purchase-receive", "采购验收入库", "验收实际到货，可同时办理入库。", <QuickForm action={savePurchaseLedger} type="purchase_receive" label="确认验收">
      <RecordChoice label="采购明细" name="itemId" ownerName="id" options={incoming} /><QuantityField label="验收数量" />
      <label className="checkbox"><input type="checkbox" name="stockNow" value="yes" defaultChecked />同时入库</label>
    </QuickForm>),
    section("purchase-stock", "已验收批次入库", "对已验收的剩余物料办理入库。", <QuickForm action={savePurchaseLedger} type="purchase_stock" label="确认入库">
      <RecordChoice label="验收批次" name="receiptId" ownerName="id" options={dueIn} /><QuantityField label="入库数量" />
    </QuickForm>),
    section("issue", "生产领料", "按领料时的移动平均单位成本计入项目。", <QuickForm action={saveInventory} type="issue_stock" label="确认领料" reason>
      <RecordChoice label="物料" name="id" options={materials} /><RecordChoice label="项目" name="orderId" options={projects} /><QuantityField />
    </QuickForm>),
    section("return", "项目退料", "选择原领料，按原始成本恢复库存。", <QuickForm action={saveInventory} type="return_stock" label="确认退料" reason>
      <RecordChoice label="原领料" name="original" ownerName="id" options={returnable} /><QuantityField />
    </QuickForm>),
    section("processing", "加工费用", "登记项目加工费用，可同时付款。", <QuickForm action={saveOrder} type="project_cost" label="保存费用" reason>
      <RecordChoice label="项目" name="id" options={projects} />
      <label>费用类型<select name="kind" defaultValue="smt">{Object.entries(costLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <AccountSelect accounts={accounts} optional /><MoneyField />
    </QuickForm>),
  ];
}

export function WorkspaceFrame(sql: Sqlite, children: ReactNode) {
  return <Frame options={[
    newOrderOption(sql),
    ...quickOptions(sql),
    newPurchaseOption(sql),
    newMaterialOption(listSuppliers(sql).map(({ id, name }) => ({ id, name }))),
    newCustomerOption(),
    ...newSupplierOptions(sql),
    newAccountOption(sql),
    newCategoryOption(),
    ...cashOptions(sql),
  ]}>{children}</Frame>;
}

export function renderWorkspace(render: (sql: Sqlite) => ReactNode) {
  return withDatabase((sql) => sql.transaction(() => WorkspaceFrame(sql, render(sql))).deferred());
}
