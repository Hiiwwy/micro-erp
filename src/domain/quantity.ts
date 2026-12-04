import { z } from "zod";
import { BusinessError, MAX_MINOR } from "./money";

export const quantityScale = 1_000_000n;
export const quantityInput = z.string().trim().regex(/^\d{1,9}(\.\d{1,6})?$/);
export const unitPriceInput = z.string().trim().regex(/^\d{1,17}(\.\d{1,6})?$/);

export function parseUnitPrice(value: string) {
  const [whole, fraction = ""] = unitPriceInput.parse(value).split(".");
  const amount = BigInt(whole) * quantityScale + BigInt(fraction.padEnd(6, "0"));
  if (amount > MAX_MINOR * 10_000n) throw new BusinessError("单位价格超过可入账范围");
  return amount;
}

export function purchaseLineValue(unitPrice: bigint, quantity: bigint) {
  return proportional(unitPrice, quantity, quantityScale * 10_000n);
}

export function unitPriceText(amount: bigint) {
  const [whole, fraction = ""] = quantityText(amount).split(".");
  return `${whole}.${fraction.padEnd(2,"0")}`;
}

export function parseQuantity(text: string, digits = 6) {
  const [whole, fraction = ""] = quantityInput.parse(text).split(".");
  const amount = BigInt(whole) * quantityScale + BigInt(fraction.padEnd(6, "0"));
  if (amount % (10n ** BigInt(6 - digits)) !== 0n) throw new BusinessError(`该物料最多支持 ${digits} 位数量小数`);
  return amount;
}

export function quantityText(amount: bigint): string {
  if (amount < 0n) return `−${quantityText(-amount)}`;
  const fraction = String(amount % quantityScale).padStart(6, "0").replace(/0+$/, "");
  return `${amount / quantityScale}${fraction ? `.${fraction}` : ""}`;
}

export function proportional(total: bigint, portion: bigint, whole: bigint): bigint {
  if (total < 0n) return -proportional(-total, portion, whole);
  return (2n * total * portion + whole) / (2n * whole);
}
