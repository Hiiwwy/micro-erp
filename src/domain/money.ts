import { formatAmount } from "./number-display";

export const MAX_MINOR = 9_223_372_036_854_775_807n;

export class BusinessError extends Error {}

export function parseMoney(value: string) {
  if (!/^\d{1,17}(?:\.\d{1,2})?$/.test(value)) {
    throw new BusinessError("金额请输入非负数字，最多两位小数");
  }
  const [yuan, fraction = ""] = value.split(".");
  const valueMinor = BigInt(yuan) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (valueMinor > MAX_MINOR) throw new BusinessError("金额超过可入账范围");
  return valueMinor;
}

export function money(value: bigint, showCurrency = true) {
  return formatAmount(value, showCurrency ? "CNY" : "");
}

export function today(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function checkCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") throw new BusinessError("请输入有效日期");
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BusinessError("请输入有效日期");
  }
}

export function checkBusinessDate(value: string) {
  checkCalendarDate(value);
  if (value > today()) throw new BusinessError("业务日期不能晚于今天");
}
