import Link from "next/link";
import type { Sqlite } from "@/db/database";
import { today } from "@/domain/money";
import { displayDecimal } from "@/domain/number-display";
import { currencies } from "@/modules/currencies";
import { listAccounts, listCategories } from "@/modules/funds";
import { listCustomers } from "@/modules/orders";
import { listSuppliers } from "@/modules/procurement";
import { readReport, reportFilters, reportProjects, reportTypes } from "@/modules/reports";
import { BusinessHeader } from "./order-pages";

export function ReportPage(sql: Sqlite, params: Record<string, unknown>) {
  const filters = reportFilters(params);
  const { start, end, type, account, project, customer, supplier, currency, category } = filters;
  const report = readReport(sql, filters);
  const closing = ["balances", "inventory", "receivables", "payables", "foreign", "position"].includes(type);
  const date = today();
  const perPage = 50;
  const pages = Math.max(1, Math.ceil(report.rows.length / perPage));
  const chosenPage = typeof params.page === "string" && /^\d{1,8}$/.test(params.page) ? Number(params.page) : 1;
  const page = Math.max(1, Math.min(pages, chosenPage));
  const offset = (page - 1) * perPage;
  const query = new URLSearchParams(filters).toString();
  return <>
    <BusinessHeader title="财务报表" intro="按业务期间查看资金、履约、经营收支和库存。">
      <div className="order-widget">
        <a className="button secondary" href={`/reports/export?${query}&format=csv`}>导出 CSV</a>
        <a className="button primary" href={`/reports/export?${query}&format=xlsx`}>导出 Excel</a>
      </div>
    </BusinessHeader>
    <div className="stack">
      <nav className="report-tabs" aria-label="报表类型">
        {Object.entries(reportTypes).map(([key, label]) => <Link className="button secondary" key={key}
          aria-current={type === key ? "page" : undefined} href={`/reports?${new URLSearchParams({ type: key, start, end })}`}>{label}</Link>)}
      </nav>
      <section className="panel">
        <div className="section-heading"><div><h2>{reportTypes[type]}</h2><p>{report.note}</p></div></div>
        <form className="filter table-filter report-filter" action="/reports">
          <input type="hidden" name="type" value={type} />
          {!closing && <label>开始日<input type="date" name="start" defaultValue={start} max={date} required /></label>}
          <label>{closing ? "截至日" : "结束日"}<input type="date" name="end" defaultValue={end} max={date} required /></label>
          {(["balances", "entries", "foreign"].includes(type)) && <label>账户<select name="account" defaultValue={account}>
            <option value="">全部账户</option>{listAccounts(sql).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
          {(["balances", "entries", "foreign"].includes(type)) && <label>币种<select name="currency" defaultValue={currency}>
            <option value="">全部币种</option>{currencies(sql).map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
          </select></label>}
          {type === "entries" && <label>分类<select name="category" defaultValue={category}>
            <option value="">全部分类</option>{listCategories(sql).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
          {["projects", "costs", "movements", "exchange"].includes(type) && <label>项目<select name="project" defaultValue={project}>
            <option value="">全部项目</option>{reportProjects(sql).map((row) => <option key={row.id} value={row.id}>{row.number} · {row.name}</option>)}
          </select></label>}
          {type === "receivables" && <label>客户<select name="customer" defaultValue={customer}>
            <option value="">全部客户</option>{listCustomers(sql).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
          {type === "payables" && <label>供应商<select name="supplier" defaultValue={supplier}>
            <option value="">全部供应商</option>{listSuppliers(sql).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
          <button className="button secondary">应用筛选</button>
        </form>
        {report.rows.length ? <div className="table-scroll"><table><thead><tr>{report.columns.map((column) => <th key={column.label} className={column.numeric ? "numeric" : undefined}>{column.label}</th>)}</tr></thead>
          <tbody>{report.rows.slice(offset, offset + perPage).map((row, index) => <tr key={index}>{row.map((value, i) =>
            <td key={i} className={report.columns[i].numeric ? "numeric" : undefined} data-cash-direction={report.columns[i].numeric ? report.columns[i].direction ?? report.rowDirections?.[offset + index] : undefined}>{report.columns[i].numeric ? displayDecimal(value.replace(/^-/, "−")) : value || "—"}</td>)}</tr>)}</tbody>
        </table></div> : <p className="empty">该条件下暂无报表数据。</p>}
        {pages > 1 && <div className="pagination"><span className="mono">{page} / {pages}</span><div className="filter">
          {page > 1 && <Link className="button secondary" href={`/reports?${query}&page=${page - 1}`}>上一页</Link>}
          {page < pages && <Link className="button secondary" href={`/reports?${query}&page=${page + 1}`}>下一页</Link>}
        </div></div>}
      </section>
    </div>
  </>;
}
