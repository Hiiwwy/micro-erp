import { renderWorkspace } from "@/components/business-options";
import { SignedReceiptPage } from "@/components/receipt-pages";
import { requireSession } from "../../session";

export default async function SignedReceipt({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return renderWorkspace((sql) => SignedReceiptPage(sql, id));
}
