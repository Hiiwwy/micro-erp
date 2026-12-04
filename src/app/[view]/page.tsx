import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronDown, Landmark } from "lucide-react";
import { type Sqlite } from "@/db/database";
import { commercialDraftHref } from "@/domain/commercial";
import { analysisPeriod } from "@/domain/analysis-period";
import { statusLabels } from "@/domain/orders";
import { accountTypes, cashKinds, transactionKinds } from "@/domain/funds";
import { amountDirection, displayDecimal, formatAmount } from "@/domain/number-display";
import { money, today } from "@/domain/money";
import { cashAccounts, listAccounts, listCategories } from "@/modules/funds";
import { accountOverview, flowDirections, flowLabel, listFlows, reconciliationHistory } from "@/modules/queries";
import { ActionForm, CreateMenu, DateField, Drawer, EditAccount, MoneyField, NewCash, NoteField, RateField } from "@/components/forms";
import { cashOptions, newAccountOption, newCategoryOption, renderWorkspace } from "@/components/business-options";
import { ListFilter, matchList } from "@/components/list-filter";
import { Customers, Orders, Receivables } from "@/components/order-pages";
import { CurrenciesPage } from "@/components/currency-page";
import { ReportPage } from "@/components/report-page";
import { Receipts } from "@/components/receipt-pages";
import { overviewPeriod } from "@/modules/overview";
import { CashTrend, ValueBreakdown } from "@/components/overview-charts";
import { PeriodPicker } from "@/components/period-picker";
import { Purchases, Suppliers } from "@/components/procurement-pages";
import { Inventory } from "@/components/inventory-pages";
import { Payables } from "@/components/purchase-operations";
import { restore } from "../actions";
import { requireSession } from "../session";

type Params = Record<string, string | string[] | undefined>;

function Header({ title, intro, children }: { title: string; intro: ReactNode; children?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1><p>{intro}</p></div>{children}</div>;
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

function CashTable({ rows, detail = false }: { rows: ReturnType<typeof listFlows>["rows"]; detail?: boolean }) {
  if (!rows.length) return <Empty>暂无资金流水。</Empty>;
  return <div className="table-scroll"><table>
    <thead><tr><th>{detail ? "交易 / 编号" : "交易"}</th>{detail && <><th>业务日期</th><th>资金账户</th></>}<th className="numeric">实际账户变动</th>{detail && <th>明细</th>}</tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      <td>{detail ? <><strong>{flowLabel(row)}</strong><small className="mono">{row.number}</small></>
        : <><Link className="text-link" href={`/flows?number=${encodeURIComponent(row.number)}`}>{flowLabel(row)}</Link><small className="mono">{row.business_date}</small></>}</td>
      {detail && <><td className="mono">{row.business_date}</td><td>{[...new Set(row.lines.map(({ name }) => name))].join(" → ")}</td></>}
      <td className="numeric">{Boolean(row.internal) && <span className="cash-direction">内部划转</span>}
        {row.changes.map((change) => {
          const direction = row.internal ? undefined : amountDirection(change.amount_minor);
          return <div className="cash-change" data-cash-direction={direction} key={`${change.account_id}:${change.currency}`}>
            {!row.internal && <span className="cash-direction">{direction ? flowDirections[direction] : "无净变动"}</span>}
            <span className="cash-amount">{formatAmount(change.amount_minor, change.currency, Number(change.digits), true)}</span>
          </div>;
        })}</td>
      {detail && <td><Drawer label="查看" heading={row.number} description={`${flowLabel(row)} · ${row.business_date}`}>
        <dl className="facts"><div><dt>分类</dt><dd>{row.category || "—"}</dd></div>
          {row.original_number && <div><dt>原交易</dt><dd>{row.original_number}</dd></div>}
          <div><dt>备注</dt><dd>{row.note || "—"}</dd></div></dl>
        <h3 className="section-title">实际账户变动</h3>
        <dl className="facts">{row.lines.map((line, index) => <div key={index}>
          <dt>{line.name}{line.economic_kind === "fee" ? " · 手续费" : row.internal ? line.amount_minor < 0n ? " · 转出本金" : " · 转入本金" : ""}</dt><dd className="mono"><span className="cash-amount" data-cash-direction={line.economic_kind === "principal" ? undefined : amountDirection(line.amount_minor)}>
            {formatAmount(line.amount_minor, line.currency, Number(line.digits), true)}</span>{line.currency !== "CNY" && <small className="subtle rate-caption"><span className="number-unit">汇率</span> {displayDecimal(line.rate)} · {formatAmount(line.base_amount_minor, "CNY", 2, true)}</small>}</dd></div>)}</dl>
        {(row.kind === "expense" || row.kind === "other_out") && row.lines[0]?.amount_minor < 0n &&
          <div className="drawer-section"><Link href={commercialDraftHref("payment_voucher", row.id)} className="button secondary">
            {row.was_reversed ? "查看付款凭证" : "生成付款凭证"}
          </Link></div>}
        {row.purchase_id ? <div className="drawer-section"><Link href={`/purchases?id=${row.purchase_id}#settlements`} className="button secondary">查看采购结算</Link></div>
          : row.order_id ? <div className="drawer-section order-widget">
          <Link href={`/orders/${row.order_id}#payment-${row.id}`} className="button secondary">查看关联订单</Link>
          {row.linked_kind === "客户收款" && <Link href={`/receipts/new/${row.id}`} className="button secondary">生成收款凭证</Link>}
        </div> : Boolean(row.was_reversed) ? <p className="feedback">该交易已冲销，原记录保留。</p>
          : row.kind !== "opening" && row.kind !== "reversal" && <div className="drawer-section"><h3>冲销录入错误</h3>
            <p className="subtle">确认后将写入与原交易相反的分录，保留原交易和操作原因。</p>
            <ActionForm requestKey={randomUUID()} label="确认冲销" tone="danger">
              <input name="type" type="hidden" value="reverse" /><input name="id" type="hidden" value={row.id} />
              <DateField date={today()} min={row.business_date} /><NoteField required label="冲销原因" />
            </ActionForm></div>}
      </Drawer></td>}
    </tr>)}</tbody>
  </table></div>;
}

function Overview(sql: Sqlite, params: Params) {
  const date = today();
  const period = analysisPeriod(params, date);
  const { start, end } = period;
  const data = overviewPeriod(sql, start, end);
  const { cash } = data;
  const report = (type: string) => `/reports?${new URLSearchParams({ type, start, end })}`;
  const balanceLabel = data.unvalued ? "已估值资金余额" : end === date ? "当前资金余额" : "期末资金余额";

  return <div className="overview">
    <Header title="经营总览" intro={<>统计期间 <span className="mono">{start}</span> 至 <span className="mono">{end}</span></>}>
      <PeriodPicker key={`${period.range}:${start}:${end}`} period={period} date={date} />
    </Header>
    <div className="stats overview-kpis" aria-label="经营重点指标">
      <section className="panel stat">
        <h2 className="stat-label">{balanceLabel}</h2>
        <div className="stat-number mono">{money(data.total)}</div>
        <small className="overview-card-note">截至 <span className="mono">{end}</span>{data.unvalued > 0 && <> · {data.unvalued} 个账户缺汇率</>}</small>
      </section>
      <section className="panel stat">
        <h2 className="stat-label">期间现金净流入</h2>
        <div className="stat-number mono" data-cash-direction={amountDirection(cash.net)}>{money(cash.net)}</div>
        <small className="overview-card-note">含个人资金和手续费</small>
      </section>
      <section className="panel stat">
        <h2 className="stat-label">期间已确认经营利润</h2>
        <div className="stat-number mono">{money(data.profit)}</div>
        <small className="overview-card-note">确认收入 <span className="mono" data-cash-direction="in">{money(data.revenue)}</span></small>
      </section>
      <section className="panel stat">
        <h2 className="stat-label">待收与待付</h2>
        <dl className="overview-split">
          <div><dt><Link className="text-link" href={report("receivables")}>客户待收</Link></dt><dd className="mono">{money(data.receivable)}</dd></div>
          <div><dt><Link className="text-link" href={report("payables")}>供应商待付</Link></dt><dd className="mono">{money(data.payable)}</dd></div>
        </dl>
        <small className="overview-card-note">截至 <span className="mono">{end}</span>{data.receivableMissing > 0 && <> · 待收有 {data.receivableMissing} 个币种缺汇率</>}</small>
      </section>
    </div>

    <div className="overview-columns">
      <section className="panel" aria-labelledby="overview-due-title">
        <div className="section-heading"><div><h2 id="overview-due-title">收付款待办</h2><p>截至日逾期及未来 14 天到期</p></div></div>
        {data.due.length ? <ul className="overview-due-list">{data.due.slice(0, 5).map((item) => <li key={item.id}>
          <div><Link className="text-link" href={item.href}>{item.label}</Link>
            <small>{item.kind} · <span className="mono">{item.date}</span>
              {item.date < end && <span className="overview-overdue"> · 逾期</span>}
              {item.date === end && " · 当日到期"}</small>
          </div>
          <strong className="mono">{formatAmount(item.amount, item.currency, item.digits)}</strong>
        </li>)}</ul> : <Empty>暂无逾期或即将到期款项。</Empty>}
      </section>
      <section className="panel" aria-labelledby="overview-trend-title">
        <div className="section-heading"><div><h2 id="overview-trend-title">现金流趋势</h2><p>按业务月份 · 人民币折算</p></div><Link className="text-link" href={report("cash")}>月度报表</Link></div>
        <CashTrend series={data.series} />
      </section>

      <section className="panel" aria-labelledby="overview-orders-title">
        <div className="section-heading"><div><h2 id="overview-orders-title">近期订单</h2>
          <p>当前 <span className="mono">{data.activeOrders.toLocaleString("zh-CN")}</span> 单进行中</p></div><Link className="text-link" href="/orders">全部订单</Link></div>
        {data.orders.length ? <div className="table-scroll"><table><thead><tr><th>订单</th><th>状态</th></tr></thead><tbody>
          {data.orders.slice(0, 4).map((order) => <tr key={order.id}>
            <td><Link className="text-link" href={`/orders/${order.id}`}>{order.name}</Link><small><span className="mono">{order.business_date}</span></small></td>
            <td><span className="badge">{statusLabels[order.status]}</span></td>
          </tr>)}
        </tbody></table></div> : <Empty>所选期间暂无订单。</Empty>}
      </section>
      <section className="panel" aria-labelledby="overview-flows-title">
        <div className="section-heading"><h2 id="overview-flows-title">近期资金流水</h2><Link className="text-link" href="/flows">全部流水</Link></div>
        <CashTable rows={data.rows.slice(0, 4)} />
      </section>
    </div>

    <details className="panel overview-analysis">
      <summary className="section-heading"><h2>经营分析明细</h2><ChevronDown size={16} aria-hidden /></summary>
      <div className="overview-columns">
        <section>
          <div className="section-heading"><h3>账户余额</h3><Link className="text-link" href={report("balances")}>余额报表</Link></div>
          {data.accounts.length ? <ul className="balance-list">{data.accounts.map((account) => <li key={account.id}>
            <Landmark size={16} aria-hidden /><span>{account.name}</span><strong className="mono">{formatAmount(account.balance, account.currency, account.digits)}</strong>
          </li>)}</ul> : <Empty><Link href="/accounts" className="text-link">管理资金账户</Link></Empty>}
        </section>
        <section>
          <div className="section-heading"><div><h3>项目利润</h3>
            <p>期间生效订单 <span className="mono">{money(data.contracts.total)}</span>{data.contracts.missing > 0 && <> · {data.contracts.missing} 个币种缺汇率</>}</p>
          </div><Link className="text-link" href={report("projects")}>项目报表</Link></div>
          <ValueBreakdown rows={data.projectProfit} empty="本期间暂无确认项目利润。" />
        </section>
        <section>
          <div className="section-heading"><h3>库存价值</h3><Link className="text-link" href={report("inventory")}>库存估值</Link></div>
          {data.stockGroups.length > 0 && <p className="overview-analysis-total">截至日合计 <strong className="mono">{money(data.inventory)}</strong></p>}
          <ValueBreakdown rows={data.stockGroups} empty="截至日暂无在库价值。" />
        </section>
        <section>
          <div className="section-heading"><h3>经营费用分布</h3><Link className="text-link" href={report("income")}>经营报表</Link></div>
          <ValueBreakdown direction="out" rows={data.costGroups} empty="本期间暂无经营费用。" />
        </section>
      </div>
    </details>
  </div>;
}

function Accounts(sql: Sqlite, params: Params) {
  const query = listQuery(params);
  const rows = accountOverview(sql).filter((row) => matchList(query, row.name, row.currency, accountTypes[row.type as keyof typeof accountTypes], row.status === "active" ? "启用" : "已归档"));
  const history = reconciliationHistory(sql);
  return <>
    <Header title="资金账户" intro="维护银行卡、支付平台及现金账户，查看期初、余额和对账记录。"><CreateMenu options={[newAccountOption(sql)]} /></Header>
    <div className="stack"><section className="panel"><div className="section-heading"><h2>全部账户</h2><span className="subtle">{rows.length} 个账户</span></div>
        <ListFilter path="/accounts" query={query} label="按账户名称、类型或币种筛选" />
        {rows.length ? <div className="table-scroll"><table><thead><tr><th>账户名称</th><th>状态</th><th className="numeric">期初余额</th><th className="numeric">当前余额</th><th>操作</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong><small>{accountTypes[row.type as keyof typeof accountTypes]} · {row.currency}</small></td><td><span className={`badge ${row.status === "active" ? "good" : ""}`}>{row.status === "active" ? "启用" : "已归档"}</span></td>
            <td className="numeric">{formatAmount(row.opening, row.currency, row.digits)}</td><td className="numeric">{formatAmount(row.balance, row.currency, row.digits)}</td><td>
              <Drawer label="管理" heading={row.name} description={`期初日期 ${row.openingDate} · ${row.currency}`}>
                <dl className="facts"><div><dt>当前余额</dt><dd className="mono">{formatAmount(row.balance, row.currency, row.digits)}</dd></div>{row.currency !== "CNY" && <><div><dt>本位币估值</dt><dd className="mono">{row.estimatedCny === null ? "缺少估值汇率" : money(row.estimatedCny)}</dd></div>
                  {row.valuation && <div><dt>估值汇率</dt><dd className="mono">{displayDecimal(row.valuation.rate)} · {row.valuation.date}</dd></div>}</>}
                  <div><dt>备注</dt><dd>{row.note || "—"}</dd></div></dl>
                <div className="drawer-section"><h3>账户资料</h3><EditAccount requestKey={randomUUID()} account={row} /></div>
                {row.status === "active" && <div className="drawer-section"><h3>账户对账</h3><p className="subtle">按实际账单登记余额。勾选调整时将生成一条差额分录。</p>
                  <ActionForm requestKey={randomUUID()} label="保存对账"><input name="type" type="hidden" value="reconcile" /><input name="accountId" type="hidden" value={row.id} />
                    <DateField date={today()} min={row.openingDate} label="对账日期" /><MoneyField label={`实际余额（${row.currency}）`} digits={row.digits} />{row.currency !== "CNY" && <RateField label="余额调整汇率（可选）" />}<NoteField label="对账说明" required />
                    <label className="checkbox"><input type="checkbox" name="adjust" value="yes" />通过余额调整确认差额</label>
                  </ActionForm></div>}
                <div className="drawer-section"><ActionForm requestKey={randomUUID()} tone="secondary" label={row.status === "active" ? "归档账户" : "重新启用账户"}>
                  <input name="type" type="hidden" value="account_status" /><input name="id" type="hidden" value={row.id} /><input name="status" type="hidden" value={row.status === "active" ? "archived" : "active"} />
                </ActionForm></div>
              </Drawer>
            </td></tr>)}</tbody></table></div> : <Empty>还没有资金账户。</Empty>}
      </section>
      <section className="panel"><div className="section-heading"><h2>近期对账记录</h2></div>
        {history.length ? <div className="table-scroll"><table><thead><tr><th>账户 / 日期</th><th className="numeric">账面余额</th><th className="numeric">实际余额</th><th className="numeric">差额</th><th>处理</th></tr></thead>
          <tbody>{history.map((row) => <tr key={row.id}><td>{row.account}<small>{row.business_date}</small></td><td className="numeric">{formatAmount(row.book_minor, row.currency, Number(row.digits))}</td><td className="numeric">{formatAmount(row.actual_minor, row.currency, Number(row.digits))}</td><td className="numeric">{formatAmount(row.actual_minor - row.book_minor, row.currency, Number(row.digits))}</td><td>{row.adjustment ? `${row.adjustment}${row.adjustment_reversed ? " · 已冲销" : ""}` : "仅记录"}<small>{row.note}</small></td></tr>)}</tbody></table></div> : <Empty>暂无对账记录。</Empty>}
      </section>
    </div>
  </>;
}

function Flows(sql: Sqlite, params: Params) {
  const accounts = listAccounts(sql);
  const accountId = typeof params.account === "string" && accounts.some(({ id }) => id === params.account) ? params.account : "";
  const kind = typeof params.kind === "string" && Object.hasOwn(transactionKinds, params.kind) ? params.kind : "";
  const direction = typeof params.direction === "string" && Object.hasOwn(flowDirections, params.direction) ? params.direction as keyof typeof flowDirections : "";
  const number = typeof params.number === "string" && /^TX-\d{8}-\d{1,14}$/.test(params.number) ? params.number : "";
  const oldestFirst = params.sort === "asc";
  const page = typeof params.page === "string" && /^\d{1,8}$/.test(params.page) ? Number(params.page) : 1;
  const result = listFlows(sql, { accountId, kind, direction, number, page, oldestFirst });
  const pageHref = (page: number) => `/flows?${new URLSearchParams({ account: accountId, kind, direction, number, sort: oldestFirst ? "asc" : "desc", page: String(page) })}`;
  return <>
    <Header title="资金流水" intro="按业务日期查看收支、内部转账、账户期初及对账调整。"><CreateMenu options={cashOptions(sql)} /></Header>
    <section className="panel">
      <form className="filter table-filter" action="/flows">
        {number && <><input type="hidden" name="number" value={number} /><Link className="text-link mono" href="/flows" aria-label="清除交易编号筛选">{number} ×</Link></>}
        <select name="account" aria-label="账户" defaultValue={accountId}><option value="">全部账户</option>{accounts.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select>
        <select name="kind" aria-label="交易类型" defaultValue={kind}><option value="">全部类型</option>{Object.entries(transactionKinds).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select>
        <select name="direction" aria-label="资金方向" defaultValue={direction}><option value="">全部方向</option>{Object.entries(flowDirections).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select>
        <select name="sort" aria-label="日期排序" defaultValue={oldestFirst ? "asc" : "desc"}><option value="desc">日期从近到远</option><option value="asc">日期从远到近</option></select><button className="button secondary">应用筛选</button>
      </form>
      <CashTable rows={result.rows} detail />
      <div className="pagination"><span className="subtle">{result.count.toString()} 条 · 第 {result.page} / {result.pages} 页</span><div className="filter">
        {result.page > 1 && <Link className="button secondary" href={pageHref(result.page - 1)}>上一页</Link>}{result.page < result.pages && <Link className="button secondary" href={pageHref(result.page + 1)}>下一页</Link>}
      </div></div>
    </section>
  </>;
}

function NewBusiness(sql: Sqlite, params: Params) {
  const accounts = cashAccounts(sql);
  const categories = listCategories(sql).filter((row) => row.status === "active");
  const initialKind = typeof params.kind === "string" && Object.hasOwn(cashKinds, params.kind) ? params.kind as keyof typeof cashKinds : "expense";
  return <><Header title="新增资金业务" intro="填写实际资金变动及其业务用途。" /><section className="panel form-page"><div className="section-heading"><h2>交易信息</h2></div><div className="panel-body">
    {accounts.length ? <NewCash key={initialKind} date={today()} requestKey={randomUUID()} accounts={accounts} categories={categories} initialKind={initialKind} />
      : <Empty>请先<Link className="text-link" href="/accounts">创建资金账户</Link>。</Empty>}
  </div></section></>;
}

function Categories(sql: Sqlite, params: Params) {
  const query = listQuery(params);
  const rows = listCategories(sql).filter((row) => matchList(query, row.name, row.direction === "in" ? "流入" : "流出", row.status === "active" ? "启用" : "已归档"));
  return <><Header title="分类管理" intro="为经营收支及其他资金变动维护可用分类。"><CreateMenu options={[newCategoryOption()]} /></Header>
    <section className="panel"><div className="section-heading"><h2>交易分类</h2></div><ListFilter path="/categories" query={query} label="按分类名称或方向筛选" /><div className="table-scroll"><table><thead><tr><th>名称</th><th>方向</th><th>状态</th><th>操作</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.direction === "in" ? "流入" : "流出"}</td><td><span className={`badge ${row.status === "active" ? "good" : ""}`}>{row.status === "active" ? "启用" : "已归档"}</span></td><td>
        <Drawer label="管理" heading={row.name} description={row.direction === "in" ? "流入分类" : "流出分类"}>
          <ActionForm requestKey={randomUUID()} label="保存名称"><input name="type" type="hidden" value="rename_category" /><input name="id" type="hidden" value={row.id} /><label>分类名称<input name="name" maxLength={70} defaultValue={row.name} required /></label></ActionForm>
          <div className="drawer-section"><ActionForm requestKey={randomUUID()} tone="secondary" label={row.status === "active" ? "归档分类" : "启用分类"}><input name="type" type="hidden" value="category_status" /><input name="id" type="hidden" value={row.id} /><input name="status" type="hidden" value={row.status === "active" ? "archived" : "active"} /></ActionForm></div>
        </Drawer>
      </td></tr>)}
    </tbody></table></div>{!rows.length && <Empty>暂无匹配的分类。</Empty>}</section></>;
}

const auditActions: Record<string, string> = { admin_init: "管理员初始化", admin_reset: "重置管理员密码", login: "登录", create_account: "新增账户", edit_account: "修改账户资料", account_status: "账户状态变更", post_cash: "资金过账", reverse: "资金冲销", reconcile: "账户对账", create_category: "新增分类", rename_category: "分类重命名", category_status: "分类状态变更", create_currency: "新增币种", save_rate: "登记汇率", import_materials: "批量导入物料", backup_export: "导出备份", backup_restored: "恢复备份" };

function Data(sql: Sqlite) {
  const rows = sql.prepare<[], { id: bigint; action: string; subject_id: string; created_at: string }>("SELECT id,action,subject_id,created_at FROM audit_logs ORDER BY id DESC LIMIT 20").all();
  return <><Header title="备份与恢复" intro="保存可验证的账套副本，或使用已有备份恢复工作室数据。" /><div className="dashboard-grid">
    <section className="panel"><div className="section-heading"><h2>下载备份</h2></div><div className="panel-body stack"><p className="subtle">备份包含完整 SQLite 快照与完整性摘要。请将文件保存在受控位置。</p><a className="button primary" href="/backup" download>下载备份文件</a></div></section>
    <section className="panel"><div className="section-heading"><h2>恢复数据</h2></div><div className="panel-body"><p className="subtle">恢复会替换当前账套。系统先保存预恢复备份，并在恢复成功后要求重新登录。</p>
      <ActionForm action={restore} tone="danger" label="确认恢复"><label>备份文件<input type="file" name="backup" required accept=".microerp,application/octet-stream" /></label><label>当前管理员密码<input name="password" type="password" required maxLength={256} autoComplete="current-password" /></label><label>输入「恢复」确认<input name="confirmation" required maxLength={2} /></label></ActionForm>
    </div></section>
    <section className="panel"><div className="section-heading"><h2>物料档案</h2></div><div className="panel-body order-widget">
      <Link href="/inventory/import" className="button secondary">导入物料</Link><Link href="/inventory/export" prefetch={false} download className="button secondary">导出在用物料</Link>
    </div></section>
    <section className="panel cash-breakdown"><div className="section-heading"><h2>近期操作日志</h2></div>{rows.length ? <div className="table-scroll"><table><thead><tr><th>操作</th><th>业务对象</th><th>时间（上海）</th></tr></thead><tbody>
      {rows.map((row) => <tr key={String(row.id)}><td>{auditActions[row.action] || row.action}</td><td className="mono">{row.subject_id}</td><td>{new Date(row.created_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</td></tr>)}
    </tbody></table></div> : <Empty>暂无操作记录。</Empty>}</section>
  </div></>;
}

const listQuery = (params: Params) => typeof params.q === "string" ? params.q.slice(0, 120) : "";

const renderers = {
  overview: Overview, accounts: Accounts, flows: Flows, new: NewBusiness, categories: Categories, data: Data,
  customers: (sql: Sqlite, params: Params) => Customers(sql, typeof params.id === "string" ? params.id : undefined, listQuery(params)),
  orders: (sql: Sqlite, params: Params) => Orders(sql, typeof params.customer === "string" ? params.customer : undefined, params.action === "collect", listQuery(params)),
  receivables: Receivables, receipts: Receipts,
  suppliers: (sql: Sqlite, params: Params) => Suppliers(sql, typeof params.id === "string" ? params.id : undefined, listQuery(params)),
  purchases: (sql: Sqlite, params: Params) => Purchases(sql, typeof params.id === "string" ? params.id : undefined, typeof params.supplier === "string" ? params.supplier : undefined, listQuery(params)),
  inventory: (sql: Sqlite, params: Params) => Inventory(sql, typeof params.id === "string" ? params.id : undefined, listQuery(params)),
  payables: Payables, reports: ReportPage, currencies: CurrenciesPage,
};

export default async function Workspace({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<Params> }) {
  const { view } = await params;
  if (!Object.hasOwn(renderers, view)) notFound();
  await requireSession();
  const filters = await searchParams;
  return renderWorkspace((sql) => renderers[view as keyof typeof renderers](sql, filters));
}
