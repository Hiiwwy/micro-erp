import type { Sqlite } from "../db/database";
import { dateOr } from "../domain/analysis-period";
import { today } from "../domain/money";
import { formatAmount, type CashDirection } from "../domain/number-display";
import { costLabels } from "../domain/orders";
import { quantityText } from "../domain/quantity";
import { accountOverview, cashPeriod, flowLabel, listFlows } from "./queries";
import { holdingReport } from "./fx-holdings";
import { contractBalances, settlementPeriod } from "./order-exchange";
import { receivables } from "./orders";
import { payables } from "./purchase-ledger";
import { grossMargin, recognitionPeriod } from "./recognition";

export const reportTypes = {
  cash: "月度现金流", balances: "资金余额", entries: "资金分录",
  income: "经营收支", projects: "项目利润", costs: "项目成本", receivables: "客户待收", payables: "供应商待付",
  inventory: "库存估值", movements: "库存变动", exchange: "汇兑损益", foreign: "外币估值", position: "经营资产与负债",
} as const;

type ReportType = keyof typeof reportTypes;
export type ReportFilters = { type: ReportType; start: string; end: string; account: string; project: string; customer: string; supplier: string; currency: string; category: string };
type Row = string[];
export type Report = {
  columns: { label: string; numeric?: boolean; direction?: CashDirection }[];
  rows: Row[];
  rowDirections?: (CashDirection | undefined)[];
  note: string;
};

export function reportFilters(params: Record<string, unknown>): ReportFilters {
  const end = dateOr(params.end, today());
  const proposed = dateOr(params.start, end.slice(0, 7) + "-01");
  const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value) ? value : "";
  return {
    type: typeof params.type === "string" && Object.hasOwn(reportTypes, params.type) ? params.type as ReportType : "cash",
    start: proposed <= end ? proposed : end,
    end, account: uuid(params.account), project: uuid(params.project), customer: uuid(params.customer), supplier: uuid(params.supplier),
    currency: typeof params.currency === "string" && /^[A-Z]{3}$/.test(params.currency) ? params.currency : "",
    category: typeof params.category === "string" && /^[a-z0-9-]{1,80}$/.test(params.category) ? params.category : "",
  };
}

const numeric = (label: string, direction?: CashDirection) => ({ label, numeric: true, direction });
const text = (label: string) => ({ label });
const amount = (minor: bigint, digits = 2) => formatAmount(minor, "", digits).replaceAll(",", "").replace("−", "-");

const stockLabels: Record<string, string> = { opening: "期初库存", purchase_in: "采购入库", issue: "项目领料", return: "项目退料", supplier_return: "采购退货",
  count: "库存盘点", loss: "报损", adjust: "库存调整" };
const dueLabels: Record<string, string> = { late: "已逾期", overdue: "已逾期", today: "今日到期", upcoming: "未到期", undated: "未设日期" };

const entryLabels: Record<string, string> = {
  income: "经营收入", expense: "经营支出", other: "其他业务", fee: "手续费",
  principal: "内部划转本金", owner: "个人资金", adjustment: "对账调整", opening: "账户期初",
};

export function cashSeries(sql: Sqlite, start: string, end: string) {
  const rows = [];
  let month = start.slice(0, 7);
  const final = end.slice(0, 7);
  while (month <= final) {
    const from = month === start.slice(0, 7) ? start : `${month}-01`;
    const to = month === final ? end : `${month}-31`;
    rows.push({ month, ...cashPeriod(sql, from, to) });
    const cursor = new Date(`${month}-01T00:00:00Z`);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    month = cursor.toISOString().slice(0, 7);
  }
  return rows;
}

export function operatingPeriod(sql: Sqlite, start: string, end: string) {
  const cash = cashPeriod(sql, start, end);
  const project = recognitionPeriod(sql, start, end);
  const variances = sql.prepare<[string, string, string, string], { variance_minor: bigint }>(`
    SELECT variance_minor FROM purchase_price_changes WHERE business_date BETWEEN ? AND ?
    UNION ALL SELECT variance_minor FROM purchase_credit_notes WHERE business_date BETWEEN ? AND ?
  `).all(start, end, start, end);
  const variance = variances.reduce((sum, row) => sum + row.variance_minor, 0n);
  return { cash, project, variance, revenue: project.revenue + cash.revenue, profit: project.profit + cash.revenue - cash.cost - variance };
}

function operatingIncome(sql: Sqlite, start: string, end: string) {
  const { cash, project, variance, profit } = operatingPeriod(sql, start, end);
  const entries: { label: string; value: bigint; direction?: CashDirection }[] = [
    { label: "项目履约收入", value: project.revenue, direction: "in" },
    { label: "其他已确认经营收入", value: cash.revenue, direction: "in" },
    { label: "项目结转成本", value: project.cost, direction: "out" },
    { label: "日常经营费用及手续费", value: cash.cost, direction: "out" },
    { label: "采购净价差（正为损失）", value: variance },
    { label: "经营净利润", value: profit },
  ];
  return { rows: entries.map(({ label, value }) => [label, amount(value)]), rowDirections: entries.map(({ direction }) => direction) };
}

type Inventory = { sku: string; name: string; category: string; unit: string; quantity: bigint; value: bigint };
export function inventoryAsOf(sql: Sqlite, end: string): Inventory[] {
  const totals = new Map<string, { quantity: bigint; value: bigint }>();
  const movements = sql.prepare<[string], { material_id: string; quantity_micro: bigint; value_minor: bigint }>(`
    SELECT material_id,quantity_micro,value_minor FROM inventory_movements WHERE business_date<=?
  `).iterate(end);
  for (const movement of movements) {
    const current = totals.get(movement.material_id) || { quantity: 0n, value: 0n };
    current.quantity += movement.quantity_micro;
    current.value += movement.value_minor;
    totals.set(movement.material_id, current);
  }
  const rows = sql.prepare<[], { id: string; sku: string; name: string; category: string; unit: string }>("SELECT id,sku,name,category,unit FROM materials ORDER BY sku").all();
  return rows.flatMap((row) => {
    const total = totals.get(row.id);
    return total && (total.quantity || total.value) ? [{ ...row, ...total }] : [];
  });
}

function operatingPosition(sql: Sqlite, end: string): Row[] {
  type Amount = { amount: bigint };
  const sum = (rows: Amount[]) => rows.reduce((total, row) => total + row.amount, 0n);
  const accounts = accountOverview(sql, end);
  const cash = accounts.reduce((total, row) => total + (row.estimatedCny ?? 0n), 0n);
  const unvalued = accounts.filter((row) => row.estimatedCny === null).length;
  const stock = inventoryAsOf(sql, end).reduce((total, row) => total + row.value, 0n);
  const unsettled = payables(sql, end);
  const pendingStock = sum(sql.prepare<{ end: string }, Amount>(`
    SELECT r.amount_minor AS amount FROM purchase_receipts r WHERE r.business_date<=@end
    UNION ALL SELECT a.amount_minor FROM purchase_receipt_adjustments a JOIN purchase_price_changes p ON p.id=a.change_id WHERE p.business_date<=@end
    UNION ALL SELECT -value_minor FROM inventory_movements WHERE kind='purchase_in' AND business_date<=@end
  `).all({ end }));
  const costsPayable = sum(sql.prepare<{ end: string }, Amount>(`
    SELECT amount_minor AS amount FROM project_costs WHERE inventory_issue_id IS NULL AND business_date<=@end
    UNION ALL SELECT CASE t.kind WHEN 'reversal' THEN t.original_minor ELSE -t.original_minor END
    FROM project_cost_payments p JOIN transactions t ON t.id=p.transaction_id WHERE t.business_date<=@end
  `).all({ end }));
  const orders = sql.prepare<{ end: string }, { id: string; total_minor: bigint }>(`
    SELECT o.id,r.total_minor FROM orders o JOIN order_revisions r ON r.id=(
      SELECT v.id FROM order_revisions v WHERE v.order_id=o.id AND v.business_date<=@end ORDER BY v.seq DESC LIMIT 1
    ) WHERE o.confirmed_date<=@end
  `).all({ end });
  const customers = orders.map((row) => contractBalances(sql, row.id, end, row.total_minor));
  return [
    ["资产", "已估值资金余额", amount(cash), unvalued ? `${unvalued} 个外币账户缺少估值汇率` : ""],
    ["资产", "在库库存资产", amount(stock), "按已过账库存价值"],
    ["资产", "已验收待入库", amount(pendingStock), "验收金额扣除已入库部分"],
    ["资产", "未结履约款项", amount(customers.reduce((total, row) => total + row.receivable, 0n)), "已确认批次收入扣除抵扣款项"],
    ["资产", "供应商预付款", amount(unsettled.reduce((total, row) => total + row.advance, 0n)), ""],
    ["资产", "供应商待退款", amount(unsettled.reduce((total, row) => total + row.toRefund, 0n)), ""],
    ["负债", "采购已发生应付", amount(unsettled.reduce((total, row) => total + row.payable, 0n)), "按已验收及已确认贷项"],
    ["负债", "项目直接费用应付", amount(costsPayable), ""],
    ["负债", "客户未履约预收款", amount(customers.reduce((total, row) => total + row.advance, 0n)), "未抵扣款项中对应有效合同未履约部分"],
    ["负债", "客户超收或待退", amount(customers.reduce((total, row) => total + row.excess, 0n)), "累计核销超过截至日有效合同的款项"],
  ];
}

export function reportProjects(sql: Sqlite) {
  return sql.prepare<[], { id: string; number: string; name: string }>(
    "SELECT id,number,name FROM orders WHERE confirmed_date IS NOT NULL ORDER BY confirmed_date DESC,number DESC",
  ).all();
}

export function readReport(sql: Sqlite, filters: ReportFilters): Report {
  const { type, start, end, account, project, customer, supplier, currency, category } = filters;
  switch (type) {
    case "cash":
      return { columns: [text("月份"), numeric("外部入金（CNY）", "in"), numeric("外部出金（CNY）", "out"), numeric("净流入（CNY）"), numeric("其中个人资金净额（CNY）"), numeric("另列对账调整（CNY）")],
        rows: cashSeries(sql, start, end).map((row) => [row.month, amount(row.incoming), amount(row.outgoing), amount(row.net), amount(row.owner), amount(row.adjusted)]), note: "按资金发生日统计。外部现金流含个人资金和手续费。期初、内部划转本金和对账调整独立列示或排除。" };
    case "balances":
      return { columns: [text("账户"), text("币种"), text("期初日期"), numeric("账户余额"), numeric("估值（CNY）"), numeric("估值汇率"), text("汇率日期")],
        note: "余额以账户原币列示。非零外币余额按截至日最近登记的汇率估值，缺失汇率会单独标明。",
        rows: accountOverview(sql, end).filter((row) => (!account || account === row.id) && (!currency || row.currency === currency)).map((row) => [row.name, row.currency, row.openingDate,
          amount(row.balance, row.digits), row.estimatedCny === null ? "缺少汇率" : amount(row.estimatedCny), row.valuation?.rate || "—", row.valuation?.date || ""]) };
    case "entries":
      return { columns: [text("业务日期"), text("交易编号"), text("业务类型"), text("分录用途"), text("账户"), text("币种"), numeric("账户变动"), numeric("交易汇率"), numeric("折算金额（CNY）"), text("备注")],
        note: "一行对应一笔实际资金分录。账户筛选对分录生效，金额以原币列示，划转本金和手续费各列一行。",
        rows: listFlows(sql, { accountId: account, categoryId: category, currency, start, end, pageSize: null }).rows.flatMap((row) => row.lines
          .filter((line) => (!account || line.account_id === account) && (!currency || line.currency === currency))
          .map((line) => [row.business_date, row.number, flowLabel(row), entryLabels[line.economic_kind], line.name, line.currency,
            amount(line.amount_minor, Number(line.digits)), line.rate, amount(line.base_amount_minor), row.note])) };
    case "income":
      return { columns: [text("项目"), numeric("期间金额（CNY）")], ...operatingIncome(sql, start, end),
        note: "项目收入和成本按交付批次的确认日及更正入账日计算。客户预收、采购付款、账户划转和个人资金独立记录。" };
    case "projects":
      return { columns: [text("订单编号"), text("项目"), numeric("确认收入（CNY）"), numeric("结转成本（CNY）"), numeric("确认利润（CNY）"), numeric("毛利率")],
        rows: reportProjects(sql).filter(({ id }) => !project || id === project).flatMap((row) => {
          const { revenue, cost, profit } = recognitionPeriod(sql, start, end, row.id);
          return revenue || cost ? [[row.number, row.name, amount(revenue), amount(cost), amount(profit), grossMargin(profit, revenue).replace("−", "-")]] : [];
        }), note: "按交付确认及更正归属期间列示已确认项目利润。项目预计利润在订单详情查看。" };
    case "costs": {
      const range = { start, end, project };
      const rows = sql.prepare<typeof range, { date: string; number: string; name: string; kind: keyof typeof costLabels | "issue" | "return"; amount: bigint; note: string }>(`
        SELECT c.business_date AS date,o.number,o.name,CASE WHEN c.inventory_issue_id IS NOT NULL THEN 'issue' ELSE c.kind END AS kind,
          c.amount_minor AS amount,c.detail AS note
        FROM project_costs c JOIN orders o ON o.id=c.order_id WHERE c.business_date BETWEEN @start AND @end AND (@project='' OR o.id=@project)
        UNION ALL
        SELECT m.business_date,o.number,o.name,'return',-m.value_minor,m.note
        FROM inventory_movements m JOIN orders o ON o.id=m.order_id WHERE m.kind='return' AND m.business_date BETWEEN @start AND @end AND (@project='' OR o.id=@project)
        ORDER BY date DESC,number DESC
      `).all(range);
      return { columns: [text("发生日期"), text("订单编号"), text("项目"), text("费用类型"), numeric("发生额（CNY）"), text("说明")],
        rows: rows.map((row) => [row.date, row.number, row.name, stockLabels[row.kind] || costLabels[row.kind as keyof typeof costLabels], amount(row.amount), row.note]),
        note: "按费用或领退料发生日列出项目实际成本。已付款和营业成本结转分别在资金分录及项目利润报表查看。" };
    }
    case "receivables":
      return { columns: [text("客户"), text("订单"), text("付款计划"), text("到期日"), text("状态"), text("合同币种"), numeric("期末待收")],
        rows: receivables(sql, end, customer).map((row) => [row.customer, row.order, row.label, row.due_date, dueLabels[row.bucket], row.currency, amount(row.remaining, row.digits)]),
        note: "按截至日有效合同和核销记录列示未结分期，退款在其到账或退回日期影响待收余额。" };
    case "payables":
      return { columns: [text("供应商"), text("采购单"), text("到期日"), text("状态"), numeric("已发生待付（CNY）"), numeric("未付采购承诺（CNY）"), numeric("预付款（CNY）"), numeric("待退（CNY）")],
        rows: payables(sql, end, supplier || undefined).filter((row) => row.payable || row.outstanding || row.advance || row.toRefund)
          .map((row) => [row.supplier, row.number, row.due_date, dueLabels[row.bucket], amount(row.payable), amount(row.outstanding), amount(row.advance), amount(row.toRefund)]),
        note: "按截至日的采购验收、预付、付款及贷项列示。未付承诺包含已发生待付，两个余额分别使用。" };
    case "movements": {
      const range = { start, end, project };
      const rows = sql.prepare<typeof range, { date: string; sku: string; name: string; kind: string; unit: string; quantity: bigint; value: bigint; project: string | null; note: string }>(`
        SELECT m.business_date AS date,a.sku,a.name,m.kind,a.unit,m.quantity_micro AS quantity,m.value_minor AS value,o.number AS project,m.note
        FROM inventory_movements m JOIN materials a ON a.id=m.material_id LEFT JOIN orders o ON o.id=m.order_id
        WHERE m.business_date BETWEEN @start AND @end AND (@project='' OR o.id=@project)
        ORDER BY m.business_date DESC,m.seq DESC
      `).all(range);
      return { columns: [text("发生日期"), text("物料编号"), text("物料"), text("业务类型"), text("项目"), text("单位"), numeric("数量变动"), numeric("价值变动（CNY）"), text("说明")],
        rows: rows.map((row) => [row.date, row.sku, row.name, stockLabels[row.kind], row.project || "", row.unit, quantityText(row.quantity).replace("−", "-"), amount(row.value), row.note]),
        note: "按业务发生日列出已过账的库存变动及金额快照。预留及其释放在库存档案查看。" };
    }
    case "exchange": {
      const orders = settlementPeriod(sql, start, end).filter((row) => (!project || row.id === project) && row.amount !== 0n);
      const holdings = project ? [] : holdingReport(sql, start, end).filter((row) => row.realized !== 0n);
      return { columns: [text("来源"), text("对象"), numeric("已实现汇兑损益（CNY）")],
        rows: [...orders.map((row) => ["订单结算", row.number + " · " + row.name, amount(row.amount)]),
          ...holdings.map((row) => ["外币资金处置", row.name, amount(row.realized)])],
        note: "款项在抵扣已确认交付批次时确认结算差额。外币处置单独比较实际对价与移动平均持有成本，手续费另列。" };
    }
    case "foreign":
      return { columns: [text("账户"), text("币种"), numeric("原币余额"), numeric("持有成本（CNY）"), numeric("估值（CNY）"), numeric("未实现估值差（CNY）"), text("估值汇率日期")],
        rows: holdingReport(sql, end, end).filter((row) => (!account || row.account === account) && (!currency || row.currency === currency))
          .map((row) => [row.name, row.currency, amount(row.quantity, row.digits), amount(row.cost), row.valuation === null ? "缺少汇率" : amount(row.valuation),
            row.unrealized === null ? "—" : amount(row.unrealized), row.quote?.date || ""]),
        note: "按截至日最后可用的手工汇率估值。原币余额、历史持有成本和未实现差额分别列示，估值不生成资金流水。" };
    case "position":
      return { columns: [text("类型"), text("科目"), numeric("期末金额（CNY）"), text("口径")], rows: operatingPosition(sql, end),
        note: "按业务账本汇总截至日经营资产和负债。尚未履约的合同待收及采购未付承诺在对应业务报表查看。" };
    case "inventory":
      return { columns: [text("物料编号"), text("物料"), text("分类"), text("单位"), numeric("实存数量"), numeric("库存价值（CNY）")],
        rows: inventoryAsOf(sql, end).map((row) => [row.sku, row.name, row.category, row.unit, quantityText(row.quantity).replace("−", "-"), amount(row.value)]),
        note: "按结束日汇总已过账的实存数量和库存价值。预留不计实物出库，待入库验收批次尚未进入库存价值。" };
  }
}

export function reportCsv(report: Report) {
  const cell = (plain: string, isNumber = false) => {
    const numericText = isNumber && /^-?\d+(?:\.\d+)?%?$/.test(plain);
    const formula = !numericText && /^(?:\s*[=+@\-＝＋＠－]|[\t\r\n])/.test(plain);
    return `"${(formula ? "'" + plain : plain).replaceAll('"', '""')}"`;
  };
  const header = report.columns.map((column) => cell(column.label)).join(",");
  return "\ufeff" + [header, ...report.rows.map((row) => row.map((value, index) => cell(value, report.columns[index].numeric)).join(","))].join("\r\n") + "\r\n";
}
