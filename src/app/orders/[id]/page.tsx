import { renderWorkspace } from "@/components/business-options";
import { OrderDetailsPage } from "@/components/order-pages";
import { requireSession } from "../../session";

export default async function Detail({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return renderWorkspace((sql) => OrderDetailsPage(sql, id));
}
