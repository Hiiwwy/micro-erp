import { randomUUID } from "node:crypto";
import type { Sqlite } from "../db/database";
import { normalizeRate, type Currency } from "../domain/currency";
import { BusinessError, checkBusinessDate, today } from "../domain/money";

type CurrencyRow = { code: string; name: string; minor_digits: bigint };
type RateRow = { id: string; currency: string; effective_date: string; rate: string; note: string };

const toCurrency = ({ code, name, minor_digits }: CurrencyRow): Currency => ({ code, name, digits: Number(minor_digits) });

export function currencies(sql: Sqlite) {
  return sql.prepare<[], CurrencyRow>("SELECT * FROM currencies ORDER BY code<>'CNY',code").all().map(toCurrency);
}

export function currency(sql: Sqlite, code: string) {
  const row = sql.prepare<[string], CurrencyRow>("SELECT * FROM currencies WHERE code=?").get(code);
  if (!row) throw new BusinessError("找不到该币种");
  return toCurrency(row);
}

export function listRates(sql: Sqlite, code = "") {
  return sql.prepare<[string, string], RateRow>(`SELECT id,currency,effective_date,rate,note
    FROM exchange_rates WHERE (?='' OR currency=?) ORDER BY effective_date DESC,seq DESC LIMIT 100
  `).all(code, code);
}

export function rateAsOf(sql: Sqlite, code: string, date = today()) {
  if (code === "CNY") return { rate: "1", date };
  const row = sql.prepare<[string, string], RateRow>(`SELECT id,currency,effective_date,rate,note
    FROM exchange_rates WHERE currency=? AND effective_date<=? ORDER BY effective_date DESC,seq DESC LIMIT 1
  `).get(code, date);
  return row ? { rate: row.rate, date: row.effective_date } : null;
}

export function transactionRate(sql: Sqlite, code: string, date: string, entered?: string) {
  if (code === "CNY") return "1";
  if (entered) return normalizeRate(entered);
  const quote = rateAsOf(sql, code, date);
  if (!quote) throw new BusinessError(`请填写本笔汇率或先登记 ${code} 在交易日可用的汇率`);
  return quote.rate;
}

export function storeRate(sql: Sqlite, input: { currency: string; date: string; rate: string; note: string }) {
  checkBusinessDate(input.date);
  currency(sql, input.currency);
  if (input.currency === "CNY") throw new BusinessError("人民币本位币汇率固定为 1");
  const id = randomUUID();
  sql.prepare("INSERT INTO exchange_rates (id,currency,effective_date,rate,note) VALUES (?,?,?,?,?)")
    .run(id, input.currency, input.date, normalizeRate(input.rate), input.note);
  return { id, label: `${input.currency} · ${input.date}` };
}

export function storeCurrency(sql: Sqlite, input: { code: string; name: string; digits: string }) {
  if (sql.prepare("SELECT 1 FROM currencies WHERE code=?").get(input.code)) throw new BusinessError("该币种代码已存在");
  sql.prepare("INSERT INTO currencies VALUES (?,?,?)").run(input.code, input.name, Number(input.digits));
  return { id: input.code, label: input.name };
}
