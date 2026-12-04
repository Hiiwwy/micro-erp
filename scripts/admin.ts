import { readFileSync } from "node:fs";
import { withDatabase } from "../src/db/database";
import { setPassword } from "../src/modules/auth";

if (process.stdin.isTTY) {
  console.error("请通过标准输入传递密码，具体命令见 README.md");
  process.exit(1);
}
const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
try {
  withDatabase((sql) => setPassword(sql, password, process.argv.includes("--reset")));
  console.log("管理员密码已设置，旧会话已清除");
} catch (error) {
  console.error(error instanceof Error ? error.message : "初始化失败");
  process.exitCode = 1;
}
