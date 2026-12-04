import { amountDirection, type CashDirection } from "@/domain/number-display";
import { money } from "@/domain/money";
import type { overviewPeriod } from "@/modules/overview";

type Point = { name: string; amount: bigint };
const magnitude = (value: bigint) => value < 0n ? -value : value;
const maximum = (values: bigint[]) => values.reduce((max, value) => magnitude(value) > max ? magnitude(value) : max, 0n);

function Meter({ value, max, tone, direction }: { value: bigint; max: bigint; tone?: "muted"; direction?: CashDirection }) {
  const percent = max ? Number(magnitude(value) * 10000n / max) / 100 : 0;
  return <div className={`chart-meter${tone ? " chart-meter-muted" : ""}`} data-cash-direction={direction} aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>;
}

export function ValueBreakdown({ rows, empty, direction }: { rows: Point[]; empty: string; direction?: CashDirection }) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  const points = rows.slice(0, 6);
  const max = maximum(points.map((row) => row.amount));
  return <ul className="chart-list">{points.map((row, index) => <li key={index}>
    <div><span>{row.name}</span><strong className="mono" data-cash-direction={direction}>{money(row.amount)}</strong></div>
    <Meter value={row.amount} max={max} direction={direction} tone={!direction && row.amount < 0n ? "muted" : undefined} />
  </li>)}</ul>;
}

export function CashTrend({ series }: { series: ReturnType<typeof overviewPeriod>["series"] }) {
  if (!series.some((row) => row.incoming || row.outgoing)) return <p className="empty">本期间暂无外部现金收支。</p>;
  const max = maximum(series.flatMap((row) => [row.incoming, row.outgoing]));
  return <div className="table-scroll cash-trend"><table aria-label="月度外部收支和现金流趋势">
    <thead><tr><th>月份</th><th className="numeric">外部入金</th><th className="numeric">外部出金</th><th className="numeric">净流入</th></tr></thead>
    <tbody>{series.map(({ month, incoming, outgoing, net }) => <tr key={month}>
      <td className="mono">{month}</td>
      <td className="numeric" data-cash-direction="in">{money(incoming)}<Meter value={incoming} max={max} /></td>
      <td className="numeric" data-cash-direction="out">{money(outgoing)}<Meter value={outgoing} max={max} /></td>
      <td className="numeric" data-cash-direction={amountDirection(net)}>{money(net)}</td>
    </tr>)}</tbody>
  </table></div>;
}
