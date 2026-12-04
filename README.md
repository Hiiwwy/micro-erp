# 个人工作室经营管理系统 · Micro ERP

面向个人 PCBA 工作室的简体中文 Web 应用。订单、资金和库存共用一个 SQLite 数据库，日常录入从收款、采购、收货、领料等业务开始。系统分别展示合同金额、资金收付、已确认收入、库存资产及项目利润。

## 当前状态

第一阶段提供单用户登录、人民币资金账户、经营及其他收支、个人资金、账户转账、冲销、对账、分类及备份恢复。后续业务阶段见 [开发路线图](docs/ROADMAP.md)，验证结果见 [进度记录](docs/PROGRESS.md)。

第二阶段提供客户档案、订单、分期收退款、项目直接费用、按交付批次确认收入与成本、预计及已确认利润、项目附件和收款凭证。第三阶段提供供应商、采购与到货、待付与退款、库存及项目领退料。

第四阶段已接入经营总览的多种日期范围、财务报表与 Excel/CSV 导出，以及外币资金账户、手工汇率、外部收支和账户换汇。外币资金收支保留原币和过账汇率。外币订单支持分期核销、收款手续费、分批交付汇率、已实现汇兑损益和外币估值。采购结算仍以人民币入账。

第五阶段已提供全局搜索、报价单、形式发票、付款凭证、送货单和客户对账单。从客户详情可选截至日期生成对账单，按订单币种查看合同余额和对应的收退款明细。报价单与形式发票从订单版本生成。付款凭证从「资金流水」详情生成，送货单从订单的「交付与履约」批次生成。签发保存独立快照，支持下载 PDF、PNG 及作废。来源仍有效时可重新开具。

## 启动方式

### 在 WSL 或 Linux 本地启动

准备 Node.js `24.23.0`、Corepack、Python 3、Make 和 C++ 编译器。工作区内源代码位于 Windows `D:\micro-erp`，WSL 路径为 `/mnt/d/micro-erp`。在 WSL 运行时建议把活动 SQLite 数据放在 WSL 本地文件系统，便于保证文件锁行为和性能。

```bash
cd /mnt/d/micro-erp
corepack enable
pnpm install --frozen-lockfile
export MICRO_ERP_DATA_DIR="$HOME/.local/share/micro-erp"
pnpm db:migrate
read -rsp '设置管理员密码（至少 12 字符）: ' studio_password
printf '\n'
printf '%s' "$studio_password" | pnpm admin:init
unset studio_password
pnpm dev
```

浏览器访问 `http://localhost:3000`，用初始化的密码登录。生产模式使用 `pnpm build` 后执行 `pnpm start`。重复启动只需沿用原数据目录和账号。需要重置密码时，停止应用并通过同一方式向 `pnpm admin:init --reset` 传入新密码。

升级已有账套时先备份并停止应用，锁定安装后执行 `pnpm db:migrate`。在订单保存收款后可进入凭证预览。首次在本机导出 PDF/PNG 时，先安装 Chromium 和系统库。

```bash
pnpm exec playwright install --with-deps --only-shell chromium
```

凭证抬头、LOGO 和电子签章在单据中心维护。项目附件及本阶段单据资源保存于数据库内，每个文件最多 1 MiB，并随数据库快照恢复。

订单详情先记录实际交付，再在「分批履约确认」填写该批合同金额、结转各项实际费用及依据。最终交付的确认金额须等于尚未确认的合同金额。后到费用、折让等通过关联批次的调整记录入账。

采购前可在「库存管理」建立物料档案。采购草稿关联物料后确认生效，再按实际业务分别登记验收、入库和供应商付款。项目领料从物料详情进入，退料在原领料记录办理。「待付款」并列展示已发生应付、未结承诺、预付和待退款。

在「库存管理」可下载物料 CSV 模板、导入物料或导出在用物料档案。使用 UTF-8 CSV，每次最多 1,000 条、1 MiB。确认字段映射后先校验并预览，修正全部错误后再提交。物料编号和名称必填。可选供应商填写已有供应商的名称或 ID。通过 Excel 编辑 CSV 时，将物料编号列设为文本可保留前导零。

### Docker Compose 私有部署

```bash
docker compose up -d --build
read -rsp '设置管理员密码（至少 12 字符）: ' studio_password
printf '\n'
printf '%s' "$studio_password" | docker compose exec -T app ./node_modules/.bin/tsx scripts/admin.ts
unset studio_password
```

Compose 使用持久化数据卷并将端口绑定到宿主机回环地址。若通过私网 HTTPS 反向代理，设置 `MICRO_ERP_HTTPS=1`，并确保同一账套只运行一个实例。应用停机时执行独立管理员或维护命令可避免与恢复操作并发。

### 数据及验证

本地 `MICRO_ERP_DATA_DIR` 默认 `./data`。界面可下载 `.microerp` 备份，恢复要求当前管理员密码及明确确认，会在 `backups/` 留存预恢复备份。当前在线备份支持 15 MiB 以内的 SQLite 快照。先备份再迁移或升级。默认不生成业务数据。

```bash
pnpm typecheck
pnpm lint
pnpm test tests/ledger.test.ts tests/orders.test.ts tests/procurement.test.ts tests/inventory.test.ts
pnpm build
```

数据库、附件、模板资源及备份均在部署端保存。日常使用可离线完成。系统用于内部经营管理，税务申报及法定财务报表由工作室按实际业务另行处理。

## 文档

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 长期开发约束与验证要求 |
| [产品需求](docs/PRD.md) | 业务范围、界面功能和验收场景 |
| [系统架构](docs/ARCHITECTURE.md) | 应用分层、过账数据流、安全、部署和备份 |
| [数据库设计](docs/DATABASE.md) | 实体关系、唯一数据源、约束和迁移顺序 |
| [业务规则](docs/BUSINESS_RULES.md) | 财务计算口径、库存核算与更正规则 |
| [设计系统](docs/DESIGN_SYSTEM.md) | 主题、排版、导航、表格和交互规范 |
| [开发路线图](docs/ROADMAP.md) | 分阶段交付、验收清单和待确认决策 |
| [进度记录](docs/PROGRESS.md) | 完成项、验证、未完成事项与已知风险 |
