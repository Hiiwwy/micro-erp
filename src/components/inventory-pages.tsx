import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { saveInventory } from "@/app/actions";
import type { Sqlite } from "@/db/database";
import { displayDecimal } from "@/domain/number-display";
import { money, today } from "@/domain/money";
import { quantityText } from "@/domain/quantity";
import { averageCost, listMaterials, materialHistory } from "@/modules/inventory";
import { availableProjects, listSuppliers } from "@/modules/procurement";
import { ActionForm, CreateMenu, DateField, Drawer, MoneyField, NoteField, QuantityField, type CreateOption } from "./forms";
import { ListFilter, matchList } from "./list-filter";
import { BusinessHeader } from "./order-pages";

type Material = ReturnType<typeof listMaterials>[number];
type Supplier = { id: string; name: string };
const movementNames = { opening: "期初库存", purchase_in: "采购入库", issue: "项目领料", return: "项目退料", supplier_return: "采购退货",
  count: "库存盘点", loss: "报损", adjust: "库存调整" };
const reservationNames: Record<string,string> = { reserve: "预留", release: "释放", consume: "领料冲减" };

function MaterialFields({ row, suppliers }: { row?: Material; suppliers: Supplier[] }) {
  return <ActionForm action={saveInventory} requestKey={randomUUID()} label={row ? "保存物料资料" : "创建物料"}>
    <input type="hidden" name="type" value="save_material" /><input type="hidden" name="id" value={row?.id || ""} />
    <div className="form-pair"><label>物料编号<input name="sku" maxLength={160} defaultValue={row?.sku} required /></label>
      <label>物料名称<input name="name" maxLength={160} defaultValue={row?.name} required /></label></div>
    <div className="form-pair"><label>计量单位<input name="unit" maxLength={16} defaultValue={row?.unit || "件"} required /></label>
      <label>数量小数位<select className="numeric-input" name="digits" defaultValue={row?.quantity_digits.toString() || "0"}>{[0,1,2,3,4,5,6].map((n) => <option key={n}>{n}</option>)}</select></label></div>
    <div className="form-pair"><label>型号<input name="model" maxLength={160} defaultValue={row?.model} /></label>
      <label>制造商<input name="manufacturer" maxLength={160} defaultValue={row?.manufacturer} /></label></div>
    <div className="form-pair"><label>封装<input name="packaging" maxLength={160} defaultValue={row?.package} /></label>
      <label>物料分类<input name="category" maxLength={160} defaultValue={row?.category} /></label></div>
    <div className="form-pair"><label>库位<input name="location" maxLength={160} defaultValue={row?.location} /></label>
      <QuantityField label="安全库存" name="safety" initial={row ? quantityText(row.safety_micro) : "0"} /></div>
    <label>供应商<select name="supplierId" defaultValue={row?.supplier_id || ""}><option value="">未指定</option>
      {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
    <label>规格参数<input name="specs" maxLength={500} defaultValue={row?.specs} /></label>
    <label>Datasheet 链接<input type="url" name="datasheet" maxLength={300} defaultValue={row?.datasheet} /></label><NoteField note={row?.note} />
  </ActionForm>;
}

function StockForm({ row, command, label, children }: { row: Material; command: string; label: string; children: ReactNode }) {
  return <ActionForm action={saveInventory} requestKey={randomUUID()} label={label}>
    <input type="hidden" name="type" value={command} /><input type="hidden" name="id" value={row.id} />
    {children}<DateField date={today()} /><NoteField label="业务说明" required />
  </ActionForm>;
}

function InventoryDetails(sql: Sqlite, row: Material, suppliers: Supplier[]) {
  const { movements, reserved, counts, reservationHistory } = materialHistory(sql,row.id);
  const projects = availableProjects(sql);
  const quantities = [
    ["实存",displayDecimal(quantityText(row.quantity))], ["已预留",displayDecimal(quantityText(row.reserved))], ["可用",displayDecimal(quantityText(row.available))],
    ["库存价值",money(row.value)], ["移动平均单位成本（元）",displayDecimal(averageCost(row.value,row.quantity))],
  ];
  return <><BusinessHeader title={row.name} intro={`${row.sku} · ${row.unit}${row.location ? ` · ${row.location}` : ""}`}>
    <Link href="/inventory" className="button secondary">全部物料</Link></BusinessHeader>
    <div className="stack">
      <section className="panel"><div className="section-heading"><h2>库存余额</h2>{row.available < row.safety_micro && <span className="badge">低于安全库存</span>}</div>
        <dl className="facts compact">{quantities.map(([label,value]) => <div key={label}><dt>{label}</dt><dd className="mono">{value}</dd></div>)}</dl>
        {!row.archived && <div className="panel-body order-widget">
          <Drawer label="期初 / 盘点 / 调整" heading="库存变动" description="盘点填写实际数量。新增填写相应总成本，盘亏、报损及减少库存按当时均价转出。仅调整价值时数量填 0。">
            <StockForm row={row} command="stock_count" label="登记库存变动">
              <label>变动类型<select name="kind" defaultValue={movements.length ? "count" : "opening"}>
                {!movements.length && <option value="opening">期初库存</option>}<option value="count">盘点实存</option><option value="loss">报损</option>
                <option value="adjust_in">调整增加数量</option><option value="adjust_out">调整减少数量</option>
                <option value="value_in">增加库存价值</option><option value="value_out">减少库存价值</option>
              </select></label><QuantityField /><MoneyField label="本次总成本或价值调整额（CNY）" optional />
            </StockForm>
          </Drawer>
          {projects.length > 0 && <>
            <Drawer label="项目领料" heading="项目领料" description="按当时移动平均成本计入项目，优先消耗该项目已预留的库存。">
              <StockForm row={row} command="issue_stock" label="确认领料"><ProjectField projects={projects} /><QuantityField /></StockForm>
            </Drawer>
            <Drawer label="预留库存" heading="项目库存预留" description="预留锁定可用数量，实存及库存价值保持。">
              <StockForm row={row} command="reserve_stock" label="确认预留"><ProjectField projects={projects} /><QuantityField /></StockForm>
            </Drawer>
          </>}
        </div>}
      </section>
      {reservationHistory.length > 0 && <section className="panel"><div className="section-heading"><h2>预留变动历史</h2></div>
        <div className="table-scroll"><table><thead><tr><th>日期 / 类型</th><th>项目</th><th className="numeric">数量变动</th><th>说明</th></tr></thead><tbody>
          {reservationHistory.map((entry) => <tr key={entry.id}><td>{entry.business_date}<small>{reservationNames[entry.kind]}</small></td>
            <td><Link className="text-link" href={`/orders/${entry.order_id}`}>{entry.project}</Link></td><td className="numeric">{displayDecimal(quantityText(entry.quantity_micro))}</td><td>{entry.note}</td></tr>)}
        </tbody></table></div></section>}
      {counts.length > 0 && <section className="panel"><div className="section-heading"><h2>库存盘点历史</h2></div>
        <div className="table-scroll"><table><thead><tr><th>盘点日期</th><th className="numeric">账面数量</th><th className="numeric">盘点数量</th><th className="numeric">差异</th><th>说明</th></tr></thead><tbody>
          {counts.map((entry) => <tr key={entry.id}><td>{entry.business_date}</td><td className="numeric">{displayDecimal(quantityText(entry.before_micro))}</td><td className="numeric">{displayDecimal(quantityText(entry.counted_micro))}</td>
            <td className="numeric">{displayDecimal(quantityText(entry.counted_micro-entry.before_micro))}</td><td>{entry.note}</td></tr>)}
        </tbody></table></div></section>}
      <section className="panel"><div className="section-heading"><h2>项目预留</h2></div>
        {reserved.length ? <div className="table-scroll"><table><thead><tr><th>项目订单</th><th className="numeric">预留数量</th><th>操作</th></tr></thead><tbody>
          {reserved.map((item) => <tr key={item.orderId}><td><Link className="text-link" href={`/orders/${item.orderId}`}>{item.number}</Link></td>
            <td className="numeric">{displayDecimal(quantityText(item.quantity))} <span className="number-unit">{row.unit}</span></td><td><Drawer label="释放" heading="释放预留库存" description={`该项目可释放 ${quantityText(item.quantity)} ${row.unit}。`}>
              <StockForm row={row} command="reserve_stock" label="确认释放"><input type="hidden" name="orderId" value={item.orderId} />
                <input type="hidden" name="release" value="yes" /><QuantityField /></StockForm>
            </Drawer></td></tr>)}
        </tbody></table></div> : <p className="empty">暂无预留。</p>}
      </section>
      <section className="panel"><div className="section-heading"><h2>出入库历史</h2></div>
        {movements.length ? <div className="table-scroll"><table><thead><tr><th>日期 / 类型</th><th>项目 / 说明</th><th className="numeric">数量变动</th><th className="numeric">价值变动</th><th>操作</th></tr></thead><tbody>
          {movements.map((entry) => {
            const eligible = entry.kind === "issue" ? -entry.quantity_micro - movements.filter((movement) => movement.original_id === entry.id)
              .reduce((amount,movement) => amount+movement.quantity_micro,0n) : 0n;
            return <tr key={entry.id}><td>{entry.business_date}<small>{movementNames[entry.kind]}</small></td>
              <td>{entry.order_id && <Link className="text-link" href={`/orders/${entry.order_id}`}>{entry.project}</Link>}<small>{entry.note}</small></td>
              <td className="numeric">{displayDecimal(quantityText(entry.quantity_micro))} <span className="number-unit">{row.unit}</span></td><td className="numeric">{money(entry.value_minor)}</td>
              <td>{eligible > 0n && <Drawer label="退料" heading="按原领料退回" description={`最多可退 ${quantityText(eligible)} ${row.unit}。按原领料成本恢复库存。`}>
                <StockForm row={row} command="return_stock" label="确认退料"><input type="hidden" name="original" value={entry.id} /><QuantityField /></StockForm>
              </Drawer>}</td></tr>;
          })}
        </tbody></table></div> : <p className="empty">暂无出入库记录。</p>}
      </section>
      <section className="panel"><div className="section-heading"><h2>物料资料</h2>{row.datasheet && <a className="text-link" href={row.datasheet} rel="noreferrer" target="_blank">Datasheet</a>}</div>
        <div className="panel-body stack"><MaterialFields row={row} suppliers={suppliers} />
          <ActionForm requestKey={randomUUID()} action={saveInventory} tone="secondary" label={row.archived ? "重新启用物料" : "归档物料"}>
            <input type="hidden" name="type" value="material_status" /><input type="hidden" name="id" value={row.id} /><input type="hidden" name="archived" value={row.archived ? "no" : "yes"} />
          </ActionForm>
        </div>
      </section>
    </div>
  </>;
}

function ProjectField({ projects }: { projects: { id: string; number: string; name: string }[] }) {
  return <label>项目订单<select name="orderId" required defaultValue=""><option value="">请选择</option>
    {projects.map((row) => <option key={row.id} value={row.id}>{row.number} · {row.name}</option>)}</select></label>;
}

export function newMaterialOption(suppliers: Supplier[]): CreateOption {
  return { key: "material", label: "新增物料", description: "建立物料档案并设置计量单位与安全库存。", form: <MaterialFields suppliers={suppliers} /> };
}

export function Inventory(sql: Sqlite, id?: string, query = "") {
  const materials = listMaterials(sql);
  const suppliers = listSuppliers(sql).map(({ id,name }) => ({ id,name }));
  if (id) {
    const selected = materials.find((row) => row.id === id);
    if (!selected) notFound();
    return InventoryDetails(sql,selected,suppliers);
  }
  const value = materials.reduce((total,row) => total+row.value,0n);
  const matches = materials.filter((row) => matchList(query, row.name, row.sku, row.model, row.location));
  return <><BusinessHeader title="库存管理" intro="管理电子元器件、预留、领退料和移动加权平均成本。">
    <div className="order-widget"><Link href="/inventory/import" className="button secondary">导入物料</Link>
      <Link href="/inventory/export" prefetch={false} download className="button secondary">导出在用物料</Link><CreateMenu options={[newMaterialOption(suppliers)]} /></div>
  </BusinessHeader>
    <section className="panel"><div className="section-heading"><h2>物料档案</h2><strong>库存总价值 <span className="mono">{money(value)}</span></strong></div>
      <ListFilter path="/inventory" query={query} label="按物料名称、编号、型号或库位筛选" />
      {matches.length ? <div className="table-scroll"><table><thead><tr><th>物料 / 编号</th><th>库位</th><th className="numeric">实存</th><th className="numeric">预留</th><th className="numeric">可用</th><th className="numeric">库存价值</th></tr></thead><tbody>
        {matches.map((row) => <tr key={row.id}><td><Link className="text-link" href={`/inventory?id=${row.id}`}>{row.name}</Link><small>{row.sku} · {row.model || row.unit}</small></td>
          <td>{row.location || "—"}</td><td className="numeric">{displayDecimal(quantityText(row.quantity))}</td><td className="numeric">{displayDecimal(quantityText(row.reserved))}</td><td className="numeric">{displayDecimal(quantityText(row.available))}
            <small>{row.archived ? "已归档" : row.available < row.safety_micro ? "低库存" : null}</small></td><td className="numeric">{money(row.value)}</td></tr>)}
      </tbody></table></div> : <p className="empty">暂无物料。</p>}
    </section>
  </>;
}
