import { sessionToken } from "../session";
import { exportBackup } from "@/modules/backup";
import { BusinessError, today } from "@/domain/money";

export async function GET() {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  try {
    return new Response(exportBackup(), { headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="studio-${today()}.microerp"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return new Response(error instanceof BusinessError ? error.message : "备份失败", { status: 500 });
  }
}
