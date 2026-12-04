import { withDatabase } from "@/db/database";
import { searchWorkspace } from "@/modules/search";
import { sessionToken } from "../session";

export async function GET(request: Request) {
  if (!await sessionToken()) return new Response("请先登录", { status: 401 });
  const query = new URL(request.url).searchParams.get("q") || "";
  const results = withDatabase((sql) => sql.transaction(() => searchWorkspace(sql, query)).deferred());
  return Response.json(results, { headers: { "Cache-Control": "private, no-store" } });
}
