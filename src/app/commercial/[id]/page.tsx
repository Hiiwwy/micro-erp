import { renderWorkspace } from "@/components/business-options";
import { CommercialSignedPage } from "@/components/commercial-pages";
import { requireSession } from "../../session";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  return renderWorkspace((sql) => CommercialSignedPage(sql, id));
}
