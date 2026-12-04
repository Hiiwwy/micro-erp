import { z } from "zod";

export const languages = { zh: "中文", en: "English", both: "中英双语" } as const;
export type Language = keyof typeof languages;
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const receiptCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("issue_receipt"), id: z.uuid(), stamp: digest, language: z.enum(["zh", "en", "both"]), showTotals: z.boolean(), showStamp: z.boolean() }),
  z.object({ type: z.literal("void_receipt"), id: z.uuid(), note: z.string().trim().min(2).max(500) }),
  z.object({ type: z.literal("studio_profile"), name: z.string().trim().min(1).max(120), contact: z.string().trim().max(300),
    logo: digest.nullable(), stamp: digest.nullable(), removeLogo: z.boolean(), removeStamp: z.boolean() }),
  z.object({ type: z.literal("attach_order"), id: z.uuid(), asset: digest, name: z.string().min(1).max(180) }),
  z.object({ type: z.literal("attach_purchase"), id: z.uuid(), asset: digest, name: z.string().min(1).max(180) }),
]);

export type ReceiptData = {
  studio: string; contact: string; customer: string; order: string; project: string; paidAt: string; method: string;
  amount: string; currency?: string; digits?: number; orderCurrency?: string; orderDigits?: number; refunded: string; total: string; collected: string; outstanding: string; note: string; logoId: string | null; stampId: string | null;
};

export type ReceiptPresentation = { language: Language; showTotals: boolean; showStamp: boolean };
