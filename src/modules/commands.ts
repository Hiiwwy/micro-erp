import { createHash } from "node:crypto";
import type { Sqlite } from "../db/database";
import { BusinessError } from "../domain/money";

type Result = { id: string; label: string; href?: string };

export function audit(sql: Sqlite, action: string, subject: string, detail: string) {
  sql.prepare("INSERT INTO audit_logs (action,subject_id,created_at,detail) VALUES (?,?,?,?)")
    .run(action, subject, new Date().toISOString(), detail);
}

export function nextNumber(sql: Sqlite, prefix: string, date: string) {
  const row = sql.prepare<[string], { next_value: bigint }>(`
    INSERT INTO number_sequences VALUES (?,1) ON CONFLICT(day) DO UPDATE SET next_value=next_value+1 RETURNING next_value
  `).get(prefix === "TX" ? date : `${prefix}/${date}`)!;
  return `${prefix}-${date.replaceAll("-", "")}-${String(row.next_value).padStart(3, "0")}`;
}

export function runCommand(sql: Sqlite, key: string, input: { type: string }, execute: () => Result) {
  if (!/^[a-f0-9-]{36}$/i.test(key)) throw new BusinessError("提交标识无效，请刷新页面后重试");
  const content = JSON.stringify(input);
  const digest = createHash("sha256").update(content).digest("hex");
  return sql.transaction(() => {
    const stored = sql.prepare<[string], { result: string; digest: string }>("SELECT digest,result FROM command_requests WHERE key=?").get(key);
    if (stored) {
      if (stored.digest !== digest) throw new BusinessError("该提交标识已有其他业务，请重新打开表单");
      return JSON.parse(stored.result) as Result;
    }
    const result = execute();
    audit(sql, input.type, result.id, content);
    sql.prepare("INSERT INTO command_requests VALUES (?,?,?,?)").run(key, digest, JSON.stringify(result), new Date().toISOString());
    return result;
  }).immediate();
}
