import { z } from "zod";

export const accountTypes = {
  bank: "银行卡", alipay: "支付宝", wechat: "微信支付", wise: "Wise",
  paypal: "PayPal", cash: "现金", other: "其他",
};

export const cashKinds = {
  income: "其他已确认经营收入", expense: "经营支出", other_in: "其他入金", other_out: "其他出金",
  transfer: "账户转账", owner_in: "个人投入", owner_out: "个人提取",
};

export const transactionKinds = {
  ...cashKinds, opening: "账户期初", adjustment: "余额调整", reversal: "冲销",
};

const key = z.string().trim().min(1).max(80);
const date = z.string().trim().max(10);
const note = z.string().trim().max(500);
const reason = note.min(2, "请填写原因或说明");
const amount = z.string().trim().min(1, "请输入金额").max(20);
const currencyCode = z.string().regex(/^[A-Z]{3}$/);
const exchangeRate = z.string().trim().max(24);
const name = z.string().trim().min(1, "请输入名称").max(70);

export const createAccountInput = z.object({
  type: z.literal("create_account"), name, accountType: z.enum(Object.keys(accountTypes) as [keyof typeof accountTypes]), date, amount, note, currency: currencyCode.default("CNY"), rate: exchangeRate.default(""),
});
export const postCashInput = z.object({
  type: z.literal("post_cash"), kind: z.enum(Object.keys(cashKinds) as [keyof typeof cashKinds]),
  accountId: key, targetId: key.or(z.literal("")), categoryId: key.or(z.literal("")), date, amount,
  fee: amount.or(z.literal("")), note, rate: exchangeRate.default(""), targetRate: exchangeRate.default(""), targetAmount: amount.or(z.literal("")).default(""),
});
export const cashCommand = z.discriminatedUnion("type", [
  createAccountInput,
  postCashInput,
  createAccountInput.pick({ name: true, accountType: true, note: true }).extend({ type: z.literal("edit_account"), id: key }),
  z.object({ type: z.literal("account_status"), id: key, status: z.enum(["active", "archived"]) }),
  z.object({ type: z.literal("reconcile"), accountId: key, date, amount, note: reason, adjust: z.boolean(), rate: exchangeRate.default("") }),
  z.object({ type: z.literal("reverse"), id: key, date, note: reason }),
  z.object({ type: z.literal("create_category"), name, direction: z.enum(["in", "out"]) }),
  z.object({ type: z.literal("rename_category"), id: key, name }),
  z.object({ type: z.literal("create_currency"), code: currencyCode, name, digits: z.string().regex(/^[0-6]$/) }),
  z.object({ type: z.literal("save_rate"), currency: currencyCode, date, rate: exchangeRate, note }),
  z.object({ type: z.literal("category_status"), id: key, status: z.enum(["active", "archived"]) }),
]);

export type CashCommand = z.infer<typeof cashCommand>;
export type CashInput = z.infer<typeof postCashInput>;
export type AccountInput = z.infer<typeof createAccountInput>;
export type TransactionKind = keyof typeof transactionKinds;
