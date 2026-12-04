import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { saveProcurement, saveReceipt } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { displayDecimal } from "@/domain/number-display";
import { money, today } from "@/domain/money";
import { quantityText, unitPriceText } from "@/domain/quantity";
import { availableProjects, listPurchases, listSuppliers, originalUnitPrice, purchaseItems, supplierCandidates } from "@/modules/procurement";
import { purchaseFinancials } from "@/modules/purchase-ledger";
import { purchaseAttachments } from "@/modules/receipts";
import { ActionForm, CreateMenu, Drawer, type CreateOption } from "./forms";
import { ListFilter, matchList } from "./list-filter";
import { BusinessHeader, ContactInputs } from "./order-pages";
import { PurchaseDraftForm } from "./purchase-form";
import { PurchaseApproval, PurchasePostings } from "./purchase-operations";

type Supplier = ReturnType<typeof listSuppliers>[number];
type Draft = ReturnType<typeof listPurchases>[number];
const statusNames = { draft: "草稿", confirmed: "已确认", cancelled: "已取消" } as const;
const currencyInput = (amount: bigint) => money(amount, false).replaceAll(",", "");

function SupplierFields({ supplier }: { supplier?: Supplier }) {
  return <ActionForm action={saveProcurement} requestKey={randomUUID()} label={supplier ? "保存资料" : "创建供应商"}>
    <input name="type" type="hidden" value={supplier ? "edit_supplier" : "new_supplier"} />
    {supplier && <input name="id" type="hidden" value={supplier.id} />}
    <ContactInputs contact={supplier} nameLabel="供应商名称" />
  </ActionForm>;
}

function PurchasesTable({ rows }: { rows: Draft[] }) {
  if (!rows.length) return <p className="empty">暂无采购。</p>;
  return <div className="table-scroll"><table><thead><tr><th>采购编号 / 日期</th><th>供应商</th><th>采购用途</th><th>状态</th><th className="numeric">总金额</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      <td><Link className="text-link" href={`/purchases?id=${row.id}`}>{row.number}</Link><small>{row.business_date}</small></td>
      <td><Link className="text-link" href={`/suppliers?id=${row.supplier_id}`}>{row.supplier}</Link></td>
      <td>{row.purpose === "stock" ? "库存备货" : "项目采购"}{row.order_id && <small><Link className="text-link" href={`/orders/${row.order_id}`}>{row.project}</Link></small>}</td>
      <td><span className="badge">{statusNames[row.status]}</span></td><td className="numeric">{money(row.total_minor)}</td>
    </tr>)}</tbody></table></div>;
}

export function newSupplierOptions(sql: Sqlite): CreateOption[] {
  const options: CreateOption[] = [{ key: "supplier", label: "新增供应商", description: "填写供应商资料与付款条件。", form: <SupplierFields /> }];
  const candidates = supplierCandidates(sql);
  if (candidates.length) options.push({ key: "supplier-role", label: "复用客户档案", description: "同一往来单位可同时作为客户和供应商。",
    form: <ActionForm action={saveProcurement} requestKey={randomUUID()} label="添加供应商身份">
      <input name="type" type="hidden" value="supplier_role" /><label>往来单位<select name="id" required defaultValue="">
        <option value="">请选择</option>{candidates.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
    </ActionForm> });
  return options;
}

export function newPurchaseOption(sql: Sqlite, supplierId?: string): CreateOption {
  const suppliers = listSuppliers(sql).filter((row) => !row.archived).map(({ id, name }) => ({ id, name }));
  return { key: "purchase", label: "新增采购草稿", description: "填写供应商、采购用途和明细。", form: suppliers.length
    ? <PurchaseDraftForm date={today()} requestKey={randomUUID()} suppliers={suppliers} projects={availableProjects(sql)} supplierId={supplierId} />
    : <p className="empty"><Link href="/suppliers" className="text-link">先创建供应商</Link></p> };
}

export function Suppliers(sql: Sqlite, id?: string, query = "") {
  const rows = listSuppliers(sql);
  const supplier = rows.find((row) => row.id === id);
  if (id && !supplier) notFound();
  const orders = supplier ? listPurchases(sql,supplier.id) : [];
  const settlements = orders.filter((row) => row.confirmed_date).map((row) => purchaseFinancials(sql,row));
  if (supplier) return <><BusinessHeader title={supplier.name} intro={`${supplier.archived ? "供应商已归档" : "启用中"} · 默认币种 ${supplier.currency}`}>
    <div className="order-widget"><Link href="/suppliers" className="button secondary">全部供应商</Link>
      {!supplier.archived && <CreateMenu options={[newPurchaseOption(sql, supplier.id)]} />}</div>
  </BusinessHeader><div className="dashboard-grid accounts-grid">
    <section className="panel"><div className="section-heading"><h2>供应商采购历史</h2>{Boolean(supplier.customer) && <Link className="text-link" href={`/customers?id=${supplier.id}`}>查看客户身份</Link>}</div>
      <dl className="facts compact"><div><dt>生效采购金额累计</dt><dd className="mono">{money(settlements.reduce((n,row) => n+row.commitment,0n))}</dd></div>
        <div><dt>采购净付款</dt><dd className="mono">{money(settlements.reduce((n,row) => n+row.appliedPayments,0n))}</dd></div>
        <div><dt>已发生待付款</dt><dd className="mono">{money(settlements.reduce((n,row) => n+row.payable,0n))}</dd></div>
      </dl><PurchasesTable rows={orders.map((row) => row.confirmed_date ? { ...row,total_minor: purchaseFinancials(sql,row).commitment } : row)} /></section>
    <section className="panel"><div className="section-heading"><h2>供应商资料</h2></div><div className="panel-body stack">
      {Boolean(supplier.customer) && <p className="subtle">客户与供应商身份共用联系资料，可分别归档。</p>}
      <SupplierFields supplier={supplier} />
      <ActionForm action={saveProcurement} requestKey={randomUUID()} tone="secondary" label={supplier.archived ? "启用供应商" : "归档供应商"}>
        <input name="type" type="hidden" value="supplier_status" /><input name="id" type="hidden" value={supplier.id} />
        <input name="archived" type="hidden" value={supplier.archived ? "no" : "yes"} />
      </ActionForm>
    </div></section>
  </div></>;
  const matches = rows.filter((row) => matchList(query, row.name, row.person, row.email, row.terms));
  return <><BusinessHeader title="供应商管理" intro="维护采购往来单位与付款条件。"><CreateMenu options={newSupplierOptions(sql)} /></BusinessHeader>
    <section className="panel"><div className="section-heading"><h2>全部供应商</h2></div>
      <ListFilter path="/suppliers" query={query} label="按名称、联系人或付款条件筛选" />
      {matches.length ? <div className="table-scroll"><table><thead><tr><th>名称</th><th>付款条件</th><th>状态</th></tr></thead><tbody>
        {matches.map((row) => <tr key={row.id}><td><Link href={`/suppliers?id=${row.id}`} className="text-link">{row.name}</Link><small>{row.person || row.email}</small></td>
          <td>{row.terms || "—"}</td><td>{row.archived ? "已归档" : "启用"}</td></tr>)}
      </tbody></table></div> : <p className="empty">暂无匹配的供应商。</p>}
    </section></>;
}

export function Purchases(sql: Sqlite, id?: string, supplierId?: string, query = "") {
  const rows = listPurchases(sql);
  const selected = rows.find((row) => row.id === id);
  if (id && !selected) notFound();
  const entries = selected ? purchaseItems(sql, selected.id) : [];
  const attachments = selected ? purchaseAttachments(sql,selected.id) : [];
  const suppliers = listSuppliers(sql).filter((row) => !row.archived).map(({ id, name }) => ({ id, name }));
  const projects = availableProjects(sql);
  if (selected) return <><BusinessHeader title={selected.number} intro={`${selected.supplier} · ${statusNames[selected.status]}`}>
    <Link href="/purchases" className="button secondary">全部采购</Link></BusinessHeader>
    <div className="stack"><section className="panel"><div className="section-heading"><h2>采购明细</h2><strong className="mono">{money(selected.total_minor)}</strong></div>
      <div className="table-scroll"><table><thead><tr><th>物料</th><th className="numeric">数量 / 单位</th><th className="numeric">单价</th><th className="numeric">金额</th></tr></thead><tbody>
        {entries.map((row) => <tr key={row.id}><td>{row.description}</td><td className="numeric">{displayDecimal(quantityText(row.quantity_micro))} <span className="number-unit">{row.unit_label}</span></td>
          <td className="numeric">¥{displayDecimal(unitPriceText(originalUnitPrice(row)))}</td><td className="numeric">{money(row.line_minor)}</td></tr>)}
      </tbody></table></div><dl className="facts compact"><div><dt>运费</dt><dd className="mono">{money(selected.freight_minor)}</dd></div>
      <div><dt>其他费用</dt><dd className="mono">{money(selected.extra_minor)}</dd></div><div><dt>采购用途</dt><dd>{selected.project || "库存备货"}</dd></div></dl>
    </section>
    {selected.status === "draft" && <section className="panel"><div className="section-heading"><h2>编辑草稿</h2></div><div className="panel-body">
      <PurchaseDraftForm date={today()} requestKey={randomUUID()} suppliers={suppliers} projects={projects}
        draft={{ id: selected.id, supplier: selected.supplier_id, project: selected.order_id, purpose: selected.purpose, date: selected.business_date,
          freight: currencyInput(selected.freight_minor), extra: currencyInput(selected.extra_minor), note: selected.note,
          items: entries.map((row) => ({ description: row.description, unit: row.unit_label, quantity: quantityText(row.quantity_micro), price: unitPriceText(originalUnitPrice(row)) })) }} />
    </div></section>}
    {selected.status === "draft" ? PurchaseApproval(sql,selected,entries) : selected.confirmed_date ? PurchasePostings(sql,selected) : null}
    <section className="panel"><div className="section-heading"><h2>采购附件</h2><Drawer label="上传附件" heading="采购附件" description="支持 PDF、PNG 和 JPEG，单个文件最多 1 MiB。">
      <ActionForm action={saveReceipt} requestKey={randomUUID()} label="上传附件"><input type="hidden" name="type" value="attach_purchase" />
        <input type="hidden" name="id" value={selected.id} /><label>附件文件<input type="file" name="file" required accept="application/pdf,image/png,image/jpeg" /></label>
      </ActionForm>
    </Drawer></div>{attachments.length ? <div className="table-scroll"><table><thead><tr><th>附件</th><th>类型</th><th>大小</th></tr></thead><tbody>
      {attachments.map((file) => <tr key={file.id}><td><a className="text-link" href={`/attachments/${file.id}`} download>{file.name}</a></td><td>{file.mime}</td><td>{file.size.toString()} B</td></tr>)}
    </tbody></table></div> : <p className="empty">暂无采购附件。</p>}</section>
    </div></>;
  const matches = rows.filter((row) => matchList(query, row.number, row.supplier, row.project, statusNames[row.status]));
  return <><BusinessHeader title="采购管理" intro="录入项目采购、库存备货和采购附加费用。草稿保存后可继续编辑。">
    <CreateMenu options={[newPurchaseOption(sql, supplierId)]} /></BusinessHeader>
    <section className="panel"><div className="section-heading"><h2>全部采购</h2></div>
      <ListFilter path="/purchases" query={query} label="按采购编号、供应商或项目筛选" />
      <PurchasesTable rows={matches.map((row) => row.confirmed_date ? { ...row, total_minor: purchaseFinancials(sql, row).commitment } : row)} />
    </section></>;
}
