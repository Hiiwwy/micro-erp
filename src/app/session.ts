import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { withDatabase } from "@/db/database";
import { sessionCookie, validSession } from "@/modules/auth";

export async function sessionToken() {
  const token = (await cookies()).get(sessionCookie)?.value;
  return token && withDatabase((sql) => validSession(sql, token)) ? token : undefined;
}

export async function requireSession() {
  const token = await sessionToken();
  if (!token) redirect("/login");
  return token;
}
