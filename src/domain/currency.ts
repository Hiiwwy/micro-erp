import { BusinessError, MAX_MINOR } from "./money";

export type Currency = { code: string; name: string; digits: number };

export function parseCurrencyAmount(input: string, digits: number) {
  const [whole, fraction = "", ...extra] = input.split(".");
  if (extra.length || !/^\d{1,19}$/.test(whole) || (input.includes(".") && (!/^\d+$/.test(fraction) || fraction.length > digits))) {
    throw new BusinessError(digits ? `金额请输入非负数字，最多 ${digits} 位小数` : "该币种只接受整数金额");
  }
  const scale = 10n ** BigInt(digits);
  const amount = BigInt(whole) * scale + BigInt(fraction.padEnd(digits, "0") || "0");
  if (amount > MAX_MINOR) throw new BusinessError("金额超过可入账范围");
  return amount;
}

const rateScale = 10n ** 12n;
function rateUnits(input: string) {
  if (!/^\d{1,10}(?:\.\d{1,12})?$/.test(input)) throw new BusinessError("汇率请输入正数，最多 12 位小数");
  const [whole, fraction = ""] = input.split(".");
  const units = BigInt(whole) * rateScale + BigInt(fraction.padEnd(12, "0"));
  if (units === 0n) throw new BusinessError("汇率须大于零");
  return units;
}

export function normalizeRate(input: string) {
  const units = rateUnits(input);
  const fraction = (units % rateScale).toString().padStart(12, "0").replace(/0+$/, "");
  return `${units / rateScale}${fraction ? `.${fraction}` : ""}`;
}

export function cnyEquivalent(amount: bigint, digits: number, rate: string) {
  const scale = 10n ** BigInt(digits) * rateScale;
  const product = (amount < 0n ? -amount : amount) * rateUnits(rate) * 100n;
  const rounded = (product * 2n + scale) / (scale * 2n);
  return amount < 0n ? -rounded : rounded;
}
