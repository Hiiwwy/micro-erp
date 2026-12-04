"use server";

import { runCommercialCommand } from "@/modules/commercial";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { withDatabase } from "@/db/database";
import { BusinessError } from "@/domain/money";
import { login, logout, sessionCookie, sessionSeconds } from "@/modules/auth";
import { maxBackup, restoreBackup } from "@/modules/backup";
import { runCashCommand } from "@/modules/funds";
import { runOrderCommand } from "@/modules/orders";
import { runRecognitionCommand } from "@/modules/recognition";
import { runProcurementCommand } from "@/modules/procurement";
import { runInventoryCommand } from "@/modules/inventory";
import { materialCsvMaxBytes } from "@/domain/material-csv";
import { commitMaterialImport, previewMaterialImport, type MaterialCsvPreview } from "@/modules/material-import";
import { runPurchaseLedger } from "@/modules/purchase-ledger";
import { runReceiptCommand, uploadedAsset } from "@/modules/receipts";
import { requireSession } from "./session";

export type FormResult = { success?: string; error?: string; href?: string; receiptHref?: string };

function failure(error: unknown): FormResult {
  if (error instanceof BusinessError) return { error: error.message };
  if (error instanceof ZodError) return { error: "请检查表单中的必填项、金额及选项" };
  if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") return { error: "账套正在写入，请重试" };
  console.error("Micro ERP operation failed", error instanceof Error ? error.name : "UnknownError");
  return { error: "操作未能完成，请重试或检查本地应用日志" };
}

export async function signIn(_state: FormResult, form: FormData): Promise<FormResult> {
  let token: string;
  try {
    token = withDatabase((sql) => login(sql, String(form.get("password") || "")));
  } catch (error) {
    return failure(error);
  }
  (await cookies()).set(sessionCookie, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.MICRO_ERP_HTTPS === "1", path: "/", maxAge: sessionSeconds,
  });
  redirect("/overview");
}

export async function signOut() {
  const token = await requireSession();
  withDatabase((sql) => logout(sql, token));
  (await cookies()).delete(sessionCookie);
  redirect("/login");
}

export async function saveFunds(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const values = { ...Object.fromEntries(form), adjust: form.get("adjust") === "yes" };
    const result = withDatabase((sql) => runCashCommand(sql, String(form.get("requestKey")), values));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}` };
  } catch (error) {
    return failure(error);
  }
}

export async function saveOrder(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const values: Record<string, unknown> = Object.fromEntries(form);
    for (const name of ["confirm", "archived", "cancel", "final"]) values[name] = form.get(name) === "yes";
    if (values.type === "create_order") {
      const units = form.getAll("itemUnit");
      const quantities = form.getAll("itemQuantity");
      values.items = form.getAll("itemDescription").map((description, index) => ({ description, quantity: quantities[index], unit: units[index] }));
      const due = form.getAll("planDue");
      const amounts = form.getAll("planAmount");
      values.plans = form.getAll("planLabel").map((label, index) => ({ label, due: due[index], amount: amounts[index] }));
    }
    const result = withDatabase((sql) => runOrderCommand(sql, String(form.get("requestKey")), values));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href,
      receiptHref: values.type === "order_receipt" ? `/receipts/new/${result.id}` : undefined };
  } catch (error) {
    return failure(error);
  }
}

export async function saveRecognition(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const costs = form.getAll("costId").map((id) => ({ id, amount: form.get(`costAmount-${id}`) || "", reduce: form.get(`costReduce-${id}`) === "yes" }));
    const input = { ...Object.fromEntries(form), costs, reduceRevenue: form.get("reduceRevenue") === "yes" };
    const result = withDatabase((sql) => runRecognitionCommand(sql, String(form.get("requestKey")), input));
    revalidatePath("/", "layout");
    return { success: result.label, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function saveProcurement(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const values: Record<string, unknown> = { ...Object.fromEntries(form), archived: form.get("archived") === "yes" };
    if (values.type === "purchase_draft") {
      const unit = form.getAll("unitLabel");
      const quantity = form.getAll("itemQuantity");
      const price = form.getAll("itemPrice");
      values.items = form.getAll("itemDescription").map((description, index) => ({ description, unitLabel: unit[index], quantity: quantity[index], price: price[index] }));
    }
    const result = withDatabase((sql) => runProcurementCommand(sql, String(form.get("requestKey")), values));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function saveInventory(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const values = { ...Object.fromEntries(form), archived: form.get("archived") === "yes", release: form.get("release") === "yes" };
    const result = withDatabase((sql) => runInventoryCommand(sql,String(form.get("requestKey")),values));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function previewMaterials(content: string, mapping: unknown): Promise<{ preview?: MaterialCsvPreview; error?: string }> {
  await requireSession();
  try {
    return { preview: withDatabase((sql) => previewMaterialImport(sql, content, mapping)) };
  } catch (error) {
    return { error: failure(error).error };
  }
}

export async function importMaterials(content: string, mapping: unknown, digest: string, requestKey: string): Promise<FormResult> {
  await requireSession();
  try {
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > materialCsvMaxBytes) throw new BusinessError("CSV 文件不能超过 1 MiB");
    const result = withDatabase((sql) => commitMaterialImport(sql, requestKey, content, mapping, digest));
    revalidatePath("/", "layout");
    return { success: result.label, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function savePurchaseLedger(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const links = form.getAll("itemId").map((itemId) => ({ itemId, materialId: form.get(`material-${itemId}`) || "", extra: form.get(`extra-${itemId}`) || "" }));
    const values = { ...Object.fromEntries(form), links, stockNow: form.get("stockNow") === "yes" };
    const result = withDatabase((sql) => runPurchaseLedger(sql,String(form.get("requestKey")),values));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function saveCommercial(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const result = withDatabase((sql) => runCommercialCommand(sql, String(form.get("requestKey")), Object.fromEntries(form)));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function saveReceipt(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  try {
    const values: Record<string, unknown> = Object.fromEntries(form);
    for (const name of ["showTotals", "showStamp", "removeLogo", "removeStamp"]) values[name] = form.get(name) === "yes";
    const assets: NonNullable<Awaited<ReturnType<typeof uploadedAsset>>>[] = [];
    if (values.type === "studio_profile") {
      for (const key of ["logo", "stamp"]) {
        const upload = await uploadedAsset(form.get(key), true);
        values[key] = upload?.id || null;
        if (upload) assets.push(upload);
      }
    }
    if (values.type === "attach_order" || values.type === "attach_purchase") {
      const file = form.get("file");
      const upload = await uploadedAsset(file, false);
      if (!upload || !(file instanceof File)) throw new BusinessError("请选择待上传附件");
      values.asset = upload.id;
      values.name = file.name.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180).trim() || "attachment";
      assets.push(upload);
    }
    await requireSession();
    const result = withDatabase((sql) => runReceiptCommand(sql, String(form.get("requestKey")), values, assets));
    revalidatePath("/", "layout");
    return { success: `已保存 · ${result.label}`, href: result.href };
  } catch (error) {
    return failure(error);
  }
}

export async function restore(_state: FormResult, form: FormData): Promise<FormResult> {
  await requireSession();
  const file = form.get("backup");
  if (!(file instanceof File) || file.size === 0 || file.size > maxBackup) return { error: "请选择小于 21 MiB 的备份文件" };
  if (form.get("confirmation") !== "恢复") return { error: "请输入「恢复」确认" };
  try {
    const content = await file.text();
    await requireSession();
    restoreBackup(content, String(form.get("password") || ""));
  } catch (error) {
    return failure(error);
  }
  (await cookies()).delete(sessionCookie);
  revalidatePath("/", "layout");
  redirect("/login?restored=1");
}
