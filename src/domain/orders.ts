import { z } from "zod";

export const statusLabels = {
  draft: "草稿", pending: "待确认", confirmed: "已确认", purchasing: "采购中", production: "生产中",
  ready: "待交付", delivered: "已交付", completed: "已完成", cancelled: "已取消",
} as const;
export const costLabels = { pcb: "PCB 打板", smt: "SMT / 加工", logistics: "项目物流", other: "其他直接费用" } as const;
export const paymentMethods = { bank: "银行转账", alipay: "支付宝", wechat: "微信支付", cash: "现金", other: "其他" } as const;

const id = z.uuid();
const date = z.string().trim().max(10);
const name = z.string().trim().min(1).max(120);
const short = z.string().trim().max(120);
const note = z.string().trim().max(500);
const reason = note.min(2);
const money = z.string().trim().min(1).max(20);
const method = z.enum(["bank", "alipay", "wechat", "cash", "other"]);
const currencyCode = z.string().regex(/^[A-Z]{3}$/);
const settlementFields = {
  accountAmount: z.string().trim().max(20).default(""), rate: z.string().trim().max(24).default(""),
  paidCurrency: currencyCode.or(z.literal("")).default(""), paidAmount: z.string().trim().max(20).default(""),
};
const item = z.object({ description: name, quantity: z.string().regex(/^\d{1,10}$/), unit: money });
const schedule = z.object({ label: name, due: date, amount: money });
export const contactFields = z.object({ name, person: short, phone: short, email: z.email().or(z.literal("")), region: short, address: note,
  currency: z.enum(["CNY", "USD", "EUR", "JPY", "HKD"]), terms: short, note });

export const orderCommand = z.discriminatedUnion("type", [
  contactFields.extend({ type: z.literal("new_customer") }),
  contactFields.extend({ type: z.literal("edit_customer"), id }),
  z.object({ type: z.literal("customer_status"), id, archived: z.boolean() }),
  z.object({ type: z.literal("create_order"), customerId: id, name, date, expected: date, note,
    currency: currencyCode.default("CNY"), confirm: z.boolean(), items: z.array(item).min(1).max(40), plans: z.array(schedule).max(20) }),
  z.object({ type: z.literal("order_status"), id, status: z.enum(["pending", "confirmed", "purchasing", "production", "ready", "completed"]), date }),
  z.object({ type: z.literal("amend_order"), id, date, amount: money, note: reason, cancel: z.boolean() }),
  z.object({ type: z.literal("deliver_order"), id, date, note: reason, final: z.boolean() }),
  z.object({ type: z.literal("order_receipt"), id, date, accountId: id, amount: money, method, scheduleId: id.or(z.literal("")), note, fee: z.string().trim().max(20).default(""), ...settlementFields }),
  z.object({ type: z.literal("order_refund"), id, paymentId: id, date, accountId: id, amount: money, method, note: reason, ...settlementFields }),
  z.object({ type: z.literal("project_cost"), id, date, kind: z.enum(["pcb", "smt", "logistics", "other"]), amount: money, note: reason, accountId: id.or(z.literal("")) }),
  z.object({ type: z.literal("project_cost_pay"), id, costId: id, date, accountId: id, amount: money, note }),
  z.object({ type: z.literal("project_cost_reverse"), id, paymentId: id, date, note: reason }),
  z.object({ type: z.literal("project_estimate"), id, amount: money.or(z.literal("")) }),
]);

export type OrderCommand = z.infer<typeof orderCommand>;
export type OrderStatus = keyof typeof statusLabels;
