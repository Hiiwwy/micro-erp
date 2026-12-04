import { randomUUID } from "node:crypto";
import type { Sqlite } from "@/db/database";
import { today } from "@/domain/money";
import { displayDecimal } from "@/domain/number-display";
import { currencies, listRates, rateAsOf } from "@/modules/currencies";
import { ActionForm, CreateMenu, DateField, NoteField, RateField, type CreateOption } from "./forms";
import { BusinessHeader } from "./order-pages";

export function CurrenciesPage(sql: Sqlite, params: Record<string, unknown>) {
  const codes = currencies(sql);
  const selected = codes.some((row) => row.code === params.currency) ? String(params.currency) : "";
  const rates = listRates(sql, selected);
  const options: CreateOption[] = [
    { key: "rate", label: "登记汇率", description: "填写 1 单位外币折合的人民币金额。新记录不会修改历史交易。",
      form: <ActionForm requestKey={randomUUID()} label="保存汇率">
        <input type="hidden" name="type" value="save_rate" />
        <label>外币<select name="currency" defaultValue={selected === "CNY" ? "" : selected} required><option value="">选择币种</option>
          {codes.filter((row) => row.code !== "CNY").map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
        </select></label>
        <DateField date={today()} label="生效日期" />
        <RateField required label="每单位外币折合人民币" /><NoteField />
      </ActionForm> },
    { key: "currency", label: "新增币种", description: "设置币种代码、名称和最小货币单位。",
      form: <ActionForm requestKey={randomUUID()} label="保存币种">
        <input type="hidden" name="type" value="create_currency" />
        <label>币种代码<input className="mono" required name="code" maxLength={3} pattern="[A-Z]{3}" placeholder="例如 GBP" /></label>
        <label>币种名称<input required name="name" maxLength={70} /></label>
        <label>小数位数<select name="digits" className="numeric-input" defaultValue="2">
          {[0, 1, 2, 3, 4, 5, 6].map((digits) => <option key={digits}>{digits}</option>)}
        </select></label>
      </ActionForm> },
  ];
  return <>
    <BusinessHeader title="币种与汇率" intro="管理原币精度和人民币折算汇率。"><CreateMenu options={options} /></BusinessHeader>
    <div className="stack">
      <section className="panel"><div className="section-heading"><h2>币种</h2></div>
        <div className="table-scroll"><table><thead><tr><th>币种</th><th className="numeric">小数位数</th><th className="numeric">可用汇率</th><th>汇率日期</th></tr></thead><tbody>
          {codes.map((row) => {
            const latest = rateAsOf(sql, row.code);
            return <tr key={row.code}><td>{row.name}<small className="mono">{row.code}</small></td><td className="numeric">{row.digits}</td>
              <td className="numeric">{latest ? displayDecimal(latest.rate) : "缺少汇率"}</td><td>{row.code === "CNY" ? "本位币" : latest?.date || "—"}</td></tr>;
          })}
        </tbody></table></div>
      </section>
      <section className="panel"><div className="section-heading"><div><h2>近期汇率记录</h2><p>同日登记多次时以最新记录作为当日参考。交易保留入账时的实际汇率。</p></div></div>
        <form className="filter table-filter" action="/currencies">
          <select name="currency" aria-label="筛选币种" defaultValue={selected}><option value="">全部外币</option>
            {codes.filter((row) => row.code !== "CNY").map((row) => <option key={row.code} value={row.code}>{row.code} · {row.name}</option>)}
          </select><button className="button secondary">应用筛选</button>
        </form>
        {rates.length ? <div className="table-scroll"><table><thead><tr><th>生效日期</th><th>币种</th><th className="numeric">汇率</th><th>备注</th></tr></thead>
          <tbody>{rates.map((row) => <tr key={row.id}><td>{row.effective_date}</td><td className="mono">{row.currency}</td>
            <td className="numeric">{displayDecimal(row.rate)}</td><td>{row.note || "—"}</td></tr>)}</tbody></table></div> : <p className="empty">暂无手工汇率记录。</p>}
      </section>
    </div>
  </>;
}
