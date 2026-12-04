import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

export type Sqlite = Database.Database;

export function dataRoot() {
  return resolve(/* turbopackIgnore: true */ process.env.MICRO_ERP_DATA_DIR || "data");
}

export function databasePath(root: string) {
  const pointer = resolve(root, "current");
  if (!existsSync(pointer)) return resolve(root, "studio.sqlite");
  const filename = readFileSync(pointer, "utf8").trim();
  if (!/^studio-[a-f0-9-]{36}\.sqlite$/.test(filename)) throw new Error("活动数据库标记无效");
  const target = resolve(root, filename);
  if (!existsSync(target)) throw new Error("活动数据库文件缺失");
  return target;
}

export function activateDatabase(root: string, filename: string) {
  const tmp = resolve(root, `.current-${randomUUID()}`);
  writeFileSync(tmp, `${filename}\n`, { mode: 0o600, flush: true });
  renameSync(tmp, resolve(root, "current"));
}

export function openSqlite(filename: string, readonly = false, fileMustExist = readonly) {
  const sql = new Database(filename, { readonly, fileMustExist, timeout: 5000 });
  sql.defaultSafeIntegers(true);
  sql.pragma("foreign_keys = ON");
  sql.pragma("trusted_schema = OFF");
  return sql;
}

export function withDatabase<T>(callback: (sql: Sqlite) => T, root = dataRoot()): T {
  const sql = openSqlite(databasePath(root), false, true);
  try {
    return callback(sql);
  } finally {
    sql.close();
  }
}

export function orm(sql: Sqlite) {
  return drizzle(sql);
}

export function availableMigrations() {
  const folder = resolve("migrations");
  return readdirSync(folder).filter((name) => /^\d+_[a-z_]+\.sql$/.test(name)).sort().map((name) => {
    const body = readFileSync(resolve(folder, name), "utf8").replaceAll("\r\n", "\n");
    return { name, body, digest: createHash("sha256").update(body).digest("hex") };
  });
}

export function applyMigrations(sql: Sqlite, migrations = availableMigrations()) {
  sql.transaction(() => {
    sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT");
    const applied = sql.prepare<[], { name: string; digest: string }>("SELECT name, digest FROM schema_migrations ORDER BY name").all();
    if (applied.some((row, index) => row.name !== migrations[index]?.name || row.digest !== migrations[index]?.digest)) {
      throw new Error("数据库迁移历史与当前应用不兼容");
    }
    const record = sql.prepare("INSERT INTO schema_migrations VALUES (?, ?)");
    for (const migration of migrations.slice(applied.length)) {
      sql.exec(migration.body);
      record.run(migration.name, migration.digest);
    }
  }).immediate();
}

export function migrate(root = dataRoot()) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const sql = openSqlite(databasePath(root));
  try {
    sql.pragma("journal_mode = DELETE");
    applyMigrations(sql);
  } finally {
    sql.close();
  }
}
