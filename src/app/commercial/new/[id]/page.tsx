import { notFound } from "next/navigation";
import { isDocumentType } from "@/domain/commercial";
import { renderWorkspace } from "@/components/business-options";
import { CommercialDraftPage } from "@/components/commercial-pages";
import { requireSession } from "../../../session";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ type?: string; date?: string }> }) {
  await requireSession();
  const { id } = await params;
  const { type, date } = await searchParams;
  if (!isDocumentType(type)) notFound();
  return renderWorkspace((sql) => CommercialDraftPage(sql, id, type, date));
}
