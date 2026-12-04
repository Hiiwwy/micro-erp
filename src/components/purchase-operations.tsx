import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import Link from "next/link";
import { savePurchaseLedger } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { displayDecimal } from "@/domain/number-display";
import { money, today } from "@/domain/money";
import { quantityText, unitPriceText } from "@/domain/quantity";
import { listAccounts } from "@/modules/funds";
import { listMaterials } from "@/modules/inventory";
import { payables, purchaseDetails } from "@/modules/purchase-ledger";
import type { Purchase, PurchaseItem } from "@/modules/procurement";
import { ActionForm, DateField, Drawer, MoneyField, NoteField, QuantityField, UnitPriceField } from "./forms";
import { BusinessHeader } from "./order-pages";

type Account = { id: string; name: string };
const date = () => today();

function PurchaseForm({ purchase, type, label, children, min, reason = false, danger = false }: {
  purchase: Purchase; type: string; label: string; children?: ReactNode; min?: string; reason?: boolean; danger?: boolean;
}) {
  return <ActionForm action={savePurchaseLedger} label={label} requestKey={randomUUID()} tone={danger ? "danger" : undefined}>
    <input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={purchase.id} />
    {children}<DateField date={date()} min={min || purchase.confirmed_date || purchase.business_date} /><NoteField label="业务说明" required={reason} />
  </ActionForm>;
}

export function PurchaseApproval(sql: Sqlite, purchase: Purchase, rows: PurchaseItem[]) {
  const materials = listMaterials(sql).filter((row) => !row.archived);
  const manual = rows.every((row) => row.line_minor === 0n);
  return <section className="panel"><div className="section-heading"><h2>采购生效</h2><div className="order-widget">
    <Drawer label="确认采购单" heading="关联物料并确认采购" description="每条确认的采购明细须对应库存物料。确认后形成采购承诺。">
      {materials.length ? <PurchaseForm purchase={purchase} type="confirm_purchase" label="确认采购单">
        <label>约定付款到期日<input type="date" name="due" /></label>
        {manual && <p className="subtle">采购明细货值均为零，请逐行填写附加费分摊，合计须为 {money(purchase.freight_minor+purchase.extra_minor)}。</p>}
        {rows.map((item) => {
          const choices = materials.filter((row) => row.unit === item.unit_label);
          const same = choices.filter((row) => row.name === item.description || row.sku === item.description);
          return <fieldset className="order-fieldset stack" key={item.id}><legend>{item.description} · {item.unit_label}</legend>
            <input type="hidden" name="itemId" value={item.id} />
            <label>关联库存物料<select name={`material-${item.id}`} defaultValue={same.length === 1 ? same[0].id : ""} required>
              <option value="">选择同单位的物料</option>{choices.map((row) => <option key={row.id} value={row.id}>{row.sku} · {row.name}</option>)}
            </select></label>{manual && <MoneyField name={`extra-${item.id}`} label="该明细分摊附加费" initial="0.00" />}
          </fieldset>;
        })}
      </PurchaseForm> : <Link className="text-link" href="/inventory">先建立库存物料档案</Link>}
    </Drawer>
    <CancelPurchase purchase={purchase} />
  </div></div><p className="panel-body subtle">生效后可分别登记供应商付款、验收和入库。未验收部分单列为采购承诺。</p></section>;
}

function CancelPurchase({ purchase }: { purchase: Purchase }) {
  return <Drawer label="取消采购" heading="取消采购" description="无验收记录时可取消采购。已预付的款项转为待退款，实际到账时再登记。">
    <PurchaseForm purchase={purchase} type="cancel_purchase" label="确认取消采购" reason danger />
  </Drawer>;
}

function AccountField({ accounts }: { accounts: Account[] }) {
  return <label>资金账户<select name="accountId" defaultValue="" required><option value="">选择账户</option>
    {accounts.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>;
}

export function PurchasePostings(sql: Sqlite, purchase: Purchase) {
  const data = purchaseDetails(sql,purchase);
  const accounts = listAccounts(sql).filter((row) => row.status === "active" && row.currency === "CNY").map(({ id,name }) => ({ id,name }));
  const active = purchase.status === "confirmed";
  const totals = [["生效采购金额",data.commitment],["未结承诺",data.outstanding],["已发生待付款",data.payable],["供应商预付",data.advance],
    ["供应商待退款",data.toRefund],["已验收待入库价值",data.items.flatMap((row) => row.details).reduce((total,row) => total+row.pendingValue,0n)],
    ["发回待确认贷项价值",data.returnedValue],["净采购价差 / 退货差额",data.variance]] as const;
  return <>
    <section className="panel"><div className="section-heading"><h2>采购账本</h2>{active && data.items.every((row) => !row.accepted) && <CancelPurchase purchase={purchase} />}</div>
      <div className="panel-body order-widget"><span className="badge">{data.arrival}</span><span className="badge">{data.settlement}</span></div>
      <dl className="facts compact">{totals.map(([label,value]) => <div key={label}><dt>{label}</dt><dd className="mono">{money(value)}</dd></div>)}</dl>
      {purchase.due_date && <p className="panel-body subtle">约定付款到期 {purchase.due_date}</p>}
    </section>
    <section className="panel"><div className="section-heading"><h2>验收、入库与调价</h2></div>
      <div className="table-scroll"><table><thead><tr><th>物料</th><th>采购数量</th><th className="numeric">已验收</th><th className="numeric">待验收</th><th className="numeric">当前采购单价</th><th>操作</th></tr></thead><tbody>
        {data.items.map((row) => <tr key={row.id}><td><Link className="text-link" href={`/inventory?id=${row.material_id}`}>{row.description}</Link></td>
          <td className="numeric">{displayDecimal(quantityText(row.quantity_micro))} <span className="number-unit">{row.unit_label}</span></td><td className="numeric">{displayDecimal(quantityText(row.accepted))}</td><td className="numeric">{displayDecimal(quantityText(row.openQuantity))}</td><td className="numeric">¥{displayDecimal(unitPriceText(row.unit))}</td>
          <td><div className="order-widget">{active && row.openQuantity > 0n && <Drawer label="验收收货" heading="采购收货验收" description={`尚待验收 ${quantityText(row.openQuantity)} ${row.unit_label}。验收形成应付，可同时办理入库。`}>
            <PurchaseForm purchase={purchase} type="purchase_receive" label="确认验收"><input name="itemId" type="hidden" value={row.id} />
              <QuantityField label="验收数量" /><label className="checkbox"><input name="stockNow" type="checkbox" value="yes" defaultChecked />同时入库</label></PurchaseForm>
          </Drawer>}{active && <Drawer label="调价" heading="登记采购调价" description="未验收及待入库部分更新价值。已入库部分按当期价差记录。">
            <PurchaseForm purchase={purchase} type="purchase_price" label="确认调价" reason><input name="itemId" type="hidden" value={row.id} /><UnitPriceField label="新采购单价（CNY）" /></PurchaseForm>
          </Drawer>}</div></td></tr>)}
      </tbody></table></div>
      {data.items.some((row) => row.details.length) && <div className="table-scroll"><table><thead><tr><th>验收日期 / 明细</th><th className="numeric">验收数量</th><th className="numeric">已入库</th><th className="numeric">待入库</th><th className="numeric">已退货</th><th>操作</th></tr></thead><tbody>
        {data.items.flatMap((row) => row.details.map((receipt) => <tr key={receipt.id}><td>{receipt.business_date} · {row.description}<small>{receipt.note}</small></td>
          <td className="numeric">{displayDecimal(quantityText(receipt.quantity_micro))}</td><td className="numeric">{displayDecimal(quantityText(receipt.stockQuantity))}</td><td className="numeric">{displayDecimal(quantityText(receipt.pendingQuantity))}</td><td className="numeric">{displayDecimal(quantityText(receipt.returned))}</td>
          <td><div className="order-widget">{active && receipt.pendingQuantity > 0n && <Drawer label="采购入库" heading="验收批次入库" description={`待入库 ${quantityText(receipt.pendingQuantity)} ${row.unit_label}，剩余待入库价值 ${money(receipt.pendingValue)}。`}>
            <PurchaseForm purchase={purchase} type="purchase_stock" label="确认入库" min={receipt.business_date}><input name="receiptId" type="hidden" value={receipt.id} /><QuantityField label="入库数量" /></PurchaseForm>
          </Drawer>}{active && receipt.stockQuantity > receipt.returned && <Drawer label="发出退货" heading="采购实物退货" description="发回时按物料当时均价转出库存，待供应商确认后另记贷项。">
            <PurchaseForm purchase={purchase} type="purchase_return" label="确认发出退货" reason min={receipt.business_date}>
              <input name="receiptId" type="hidden" value={receipt.id} /><QuantityField label="退货数量" /></PurchaseForm>
          </Drawer>}</div></td></tr>))}
      </tbody></table></div>}
      {data.items.some((row) => row.changes.length) && <div className="table-scroll"><table><thead><tr><th>调价日期 / 明细</th><th>原因</th><th className="numeric">合同差额</th><th className="numeric">当期价差</th></tr></thead><tbody>
        {data.items.flatMap((row) => row.changes.map((change) => <tr key={change.id}><td>{change.business_date} · {row.description}</td><td>{change.note}</td>
          <td className="numeric">{money(change.open_delta_minor+change.received_delta_minor)}</td><td className="numeric">{money(change.variance_minor)}</td></tr>))}
      </tbody></table></div>}
    </section>
    <section className="panel"><div className="section-heading"><h2>退货与供应商贷项</h2></div>
      {data.returns.length ? <div className="table-scroll"><table><thead><tr><th>日期 / 明细</th><th className="numeric">数量</th><th className="numeric">出库价值</th><th className="numeric">贷项金额</th><th className="numeric">退货差额</th><th>操作</th></tr></thead><tbody>
        {data.returns.map((row) => <tr key={row.id}><td>{row.business_date} · {row.description}<small>{row.note}</small></td><td className="numeric">{displayDecimal(quantityText(row.quantity_micro))}</td><td className="numeric">{money(row.value_minor)}</td>
          <td className="numeric">{row.credit === null ? "待确认" : money(row.credit)}</td><td className="numeric">{row.variance === null ? "—" : money(row.variance)}</td>
          <td>{row.credit === null && <Drawer label="确认贷项" heading="供应商贷项" description="填写供应商确认的实际贷项。贷项改变应付和待退款，到账后单独登记。">
            <PurchaseForm purchase={purchase} type="purchase_credit" label="确认供应商贷项" min={row.business_date} reason><input name="movementId" type="hidden" value={row.id} /><MoneyField label="供应商确认贷项（CNY）" /></PurchaseForm>
          </Drawer>}</td></tr>)}
      </tbody></table></div> : <p className="empty">暂无退货。</p>}
    </section>
    <section className="panel scroll-target" id="settlements"><div className="section-heading"><h2>采购付款与退款</h2>
      {active && data.outstanding > 0n && <Drawer label="供应商付款" heading="登记供应商付款" description={`未结承诺 ${money(data.outstanding)}。付款调整资金和结算状态。`}>
        <PurchaseForm purchase={purchase} type="purchase_pay" label="确认付款"><AccountField accounts={accounts} /><MoneyField label="实际付款金额（CNY）" /></PurchaseForm>
      </Drawer>}</div>
      <div className="panel-body"><p>采购净付款 <strong className="mono">{money(data.appliedPayments)}</strong></p></div>
      {data.paid.length ? <div className="table-scroll"><table><thead><tr><th>资金流水</th><th>日期 / 账户</th><th>类型</th><th className="numeric">金额</th><th>操作</th></tr></thead><tbody>
        {data.paid.map((row) => {
          const returned = data.paid.filter((ref) => ref.original_id === row.id).reduce((total,ref) => total+ref.amount,0n);
          const remaining = row.kind === "payment" ? row.amount-returned : 0n;
          return <tr key={row.id}><td>{row.number}<small>{row.note || ""}</small></td><td>{row.business_date} · {row.account}</td>
            <td>{row.kind === "payment" ? "供应商付款" : row.kind === "refund" ? "供应商退款" : "付款冲销"}</td><td className="numeric">{money(row.kind === "payment" ? -row.amount : row.amount)}</td>
            <td><div className="order-widget">{remaining > 0n && data.toRefund > 0n && <Drawer label="记录供应商退款" heading="登记实际收到的退款" description="退款关联原付款。金额不得超过原付款可退余额和供应商待退款。">
              <PurchaseForm purchase={purchase} type="purchase_refund" label="确认收到退款" min={row.business_date} reason><input name="originalId" type="hidden" value={row.id} /><AccountField accounts={accounts} /><MoneyField label="实际到账金额（CNY）" /></PurchaseForm>
            </Drawer>}{remaining > 0n && !returned && !data.toRefund && <Drawer label="冲销录入错误" heading="冲销采购付款" description="原付款保留历史，反向分录调整资金与采购结算。">
              <PurchaseForm purchase={purchase} type="purchase_reverse" label="确认冲销付款" min={row.business_date} reason danger><input name="originalId" type="hidden" value={row.id} /></PurchaseForm>
            </Drawer>}</div></td></tr>;
        })}
      </tbody></table></div> : <p className="empty">暂无采购款项。</p>}
    </section>
  </>;
}

const bucketLabels = { overdue: "已逾期", today: "今日到期", upcoming: "未到期", undated: "未设置到期日" } as const;

export function Payables(sql: Sqlite) {
  const rows = payables(sql).filter((row) => row.payable || row.outstanding || row.advance || row.toRefund);
  const summaries = [["已发生待付款",rows.reduce((n,row) => n+row.payable,0n)], ["未结采购承诺",rows.reduce((n,row) => n+row.outstanding,0n)],
    ["供应商预付",rows.reduce((n,row) => n+row.advance,0n)], ["供应商待退款",rows.reduce((n,row) => n+row.toRefund,0n)]] as const;
  return <><BusinessHeader title="待付款" intro="验收及已确认费用计入应付。未结采购承诺包含其中尚未付款的部分。" />
    <div className="stats">{summaries.map(([label,value]) => <section className="panel stat" key={label}><p className="stat-label">{label}</p><div className="stat-number mono">{money(value)}</div></section>)}</div>
    <section className="panel"><div className="section-heading"><h2>采购结算余额</h2></div>
      {rows.length ? <div className="table-scroll"><table><thead><tr><th>供应商 / 采购单</th><th>付款条款</th><th className="numeric">已发生待付款</th>
        <th className="numeric">未结承诺</th><th className="numeric">预付</th><th className="numeric">待退款</th></tr></thead><tbody>
          {rows.map((row) => <tr key={row.id}><td>{row.supplier}<small><Link className="text-link" href={`/purchases?id=${row.id}`}>{row.number}</Link></small></td>
            <td>{bucketLabels[row.bucket]}<small>{row.due_date || ""}</small></td><td className="numeric">{money(row.payable)}</td><td className="numeric">{money(row.outstanding)}</td>
            <td className="numeric">{money(row.advance)}</td><td className="numeric">{money(row.toRefund)}</td></tr>)}
        </tbody></table></div> : <p className="empty">暂无采购结算余额。</p>}
    </section></>;
}
