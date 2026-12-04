const grouped = new Intl.NumberFormat("zh-CN");

export type CashDirection = "in" | "out";

export function amountDirection(value: bigint): CashDirection | undefined {
  return value > 0n ? "in" : value < 0n ? "out" : undefined;
}

export function formatAmount(value: bigint, currency = "CNY", digits = 2, signed = false) {
  const sign = value < 0n ? "−" : signed && value > 0n ? "+" : "";
  const absolute = value < 0n ? -value : value;
  const scale = 10n ** BigInt(digits);
  const integer = grouped.format(absolute / scale);
  const fraction = digits ? `.${(absolute % scale).toString().padStart(digits, "0")}` : "";
  return `${sign}${currency === "CNY" ? "¥" : ""}${integer}${fraction}${currency && currency !== "CNY" ? ` ${currency}` : ""}`;
}

export function displayDecimal(value: string) {
  const [integer, fraction] = value.split(".");
  return `${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
}
