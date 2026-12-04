import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { activateDatabase, applyMigrations, availableMigrations, dataRoot, openSqlite, withDatabase, type Sqlite } from "../db/database";
import { BusinessError } from "../domain/money";
import { verifyPassword } from "./auth";
import { audit } from "./commands";

const maxDatabase = 15 * 1024 * 1024;
export const maxBackup = 21 * 1024 * 1024;
const format = "micro-erp.backup.v1";
const digest = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
const manifest = z.object({
  format: z.literal(format), createdAt: z.string().max(30),
  database: z.object({ name: z.literal("studio.sqlite"), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().positive().max(maxDatabase) }),
  attachments: z.tuple([]), content: z.string().max(maxBackup),
});

function schemaSignature(sql: Sqlite) {
  return JSON.stringify(sql.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all());
}

function verifyDatabase(sql: Sqlite, allowEarlier = false) {
  if (sql.pragma("integrity_check", { simple: true }) !== "ok" || sql.prepare("PRAGMA foreign_key_check").all().length) {
    throw new BusinessError("数据库完整性校验失败");
  }
  const migrations = availableMigrations();
  const rows = sql.prepare<[], { name: string; digest: string }>("SELECT name,digest FROM schema_migrations ORDER BY name").all();
  if (!rows.length || (!allowEarlier && rows.length !== migrations.length)
    || rows.some((row, index) => row.name !== migrations[index]?.name || row.digest !== migrations[index]?.digest)) {
    throw new BusinessError("备份版本和当前应用不兼容");
  }
  return migrations.slice(0, rows.length);
}

function upgradeSnapshot(staged: Sqlite, signature: string) {
  const applied = verifyDatabase(staged, true);
  if (schemaSignature(staged) === signature) {
    verifyDatabase(staged);
    return;
  }
  if (applied.length === availableMigrations().length) throw new BusinessError("备份结构与当前账套不兼容");
  const expected = openSqlite(":memory:");
  try {
    applyMigrations(expected, applied);
    if (schemaSignature(expected) !== schemaSignature(staged)) throw new BusinessError("旧版备份结构与已知迁移不一致");
  } finally {
    expected.close();
  }
  applyMigrations(staged);
  verifyDatabase(staged);
  if (schemaSignature(staged) !== signature) throw new BusinessError("迁移后的备份结构不兼容");
}

function snapshot(sql: Sqlite, filename: string) {
  sql.prepare("VACUUM INTO ?").run(filename);
  if (statSync(filename).size > maxDatabase) throw new BusinessError("账套超过当前在线备份大小限制");
  const copy = openSqlite(filename, true);
  try {
    verifyDatabase(copy);
  } finally {
    copy.close();
  }
  const content = readFileSync(filename);
  return JSON.stringify({ format, createdAt: new Date().toISOString(), attachments: [],
    database: { name: "studio.sqlite", bytes: content.length, sha256: digest(content) }, content: content.toString("base64") });
}

export function exportBackup(root = dataRoot()) {
  const work = mkdtempSync(join(root, ".backup-"));
  try {
    return withDatabase((sql) => {
      const payload = snapshot(sql, join(work, "studio.sqlite"));
      audit(sql, "backup_export", "database", "已生成一致性快照");
      return payload;
    }, root);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function restoreBackup(text: string, password: string, root = dataRoot()) {
  if (Buffer.byteLength(text) > maxBackup) throw new BusinessError("备份包超过大小限制");
  let payload: z.infer<typeof manifest>;
  try {
    payload = manifest.parse(JSON.parse(text));
  } catch {
    throw new BusinessError("请选择有效的 Micro ERP 备份文件");
  }
  const contents = Buffer.from(payload.content, "base64");
  if (contents.length !== payload.database.bytes || digest(contents) !== payload.database.sha256) {
    throw new BusinessError("备份文件校验失败，当前账套保持原状");
  }
  const id = randomUUID();
  const work = mkdtempSync(join(root, ".restore-"));
  const filename = `studio-${id}.sqlite`;
  const candidate = join(work, filename);
  try {
    withDatabase((sql) => {
      if (!verifyPassword(sql, password)) throw new BusinessError("当前管理员密码错误");
      const signature = schemaSignature(sql);
      writeFileSync(candidate, contents, { mode: 0o600, flush: true });
      const staged = openSqlite(candidate, false, true);
      try {
        upgradeSnapshot(staged, signature);
        if (!staged.prepare("SELECT 1 FROM users WHERE id=1").get()) throw new BusinessError("备份缺少管理员");
        // Preserve the current administrator so restoration cannot revive old credentials.
        const admin = sql.prepare<[], { password_hash: string }>("SELECT password_hash FROM users WHERE id=1").get()!;
        staged.transaction(() => {
          staged.prepare("UPDATE users SET password_hash=? WHERE id=1").run(admin.password_hash);
          staged.exec("DELETE FROM sessions; DELETE FROM login_attempts;");
          audit(staged, "backup_restored", "database", `预恢复备份 pre-restore-${id}.microerp`);
        })();
      } catch (error) {
        if (error instanceof BusinessError) throw error;
        throw new BusinessError("备份数据库校验未通过");
      } finally {
        staged.close();
      }

      const archive = join(root, "backups");
      mkdirSync(archive, { recursive: true, mode: 0o700 });
      const preRestore = join(archive, `pre-restore-${id}.microerp`);
      const saved = snapshot(sql, join(work, "pre-restore.sqlite"));
      writeFileSync(preRestore, saved, { mode: 0o600, flag: "wx", flush: true });
    }, root);
    renameSync(candidate, join(root, filename));
    activateDatabase(root, basename(filename));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
