import Link from "next/link";
import { renderWorkspace } from "@/components/business-options";
import { BusinessHeader } from "@/components/order-pages";
import { MaterialImport } from "@/components/material-import";
import { requireSession } from "../../session";

export default async function Page() {
  await requireSession();
  return renderWorkspace(() => <>
    <BusinessHeader title="导入物料档案" intro="创建新物料。库存期初数量及成本由库存业务登记。">
      <Link href="/inventory" className="button secondary">返回库存管理</Link>
    </BusinessHeader>
    <MaterialImport />
  </>);
}
