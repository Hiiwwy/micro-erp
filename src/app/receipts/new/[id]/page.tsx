import { renderWorkspace } from "@/components/business-options";
import { DraftReceiptPage } from "@/components/receipt-pages";
import { requireSession } from "../../../session";

export default async function NewReceipt({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return renderWorkspace((sql) => DraftReceiptPage(sql, id));
}
