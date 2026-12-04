# 数据库设计

数据库逻辑模型待评审。下表定义实体、主要字段、关系及约束。各阶段增加实际需要的迁移。

## 1. 通用约定

- 主键用内部 ID，业务编号独立唯一。每类单据的计数器按已确定的前缀及工作室业务日期分配，生成编号和正式签发同事务。历史编号不复用。
- 货币金额用 SQLite `INTEGER` 存储最小单位，TypeScript 服务端无损读取为 `bigint`，API/表单使用十进制字符串。交易存原币和已折算本位币的最小单位金额。检查数据库整数边界及聚合范围，按需要分块或用 `bigint` 汇总。
- 汇率用规范十进制 `TEXT`，以精确运算处理，初拟支持 12 位小数；币种保留可用小数位，例如 CNY/USD 2、JPY 0。数量用按物料固定精度的整数，初拟 0–6 位。对已过账币种或物料禁止直接修改其精度。
- 业务日期为工作室时区的 `YYYY-MM-DD`，另存 UTC 创建/提交时间。同一天按确定的过账序号排序。查询可还原业务日期截点，审计可还原何时录入、何时更正。
- 用 `NOT NULL`、外键、`UNIQUE`、`CHECK` 和必要的部分唯一索引直接表达静态约束。金额、库存量、角色、退款总额等跨行约束在事务中验证。账本事实和引用的主数据禁止级联删除，主数据可归档。

## 2. 关系图

图中 `||` 表示恰好一条，`o|` 表示零或一条，`o{` 表示零或多条。仅绘制主要业务关系。

```mermaid
erDiagram
    CURRENCIES ||--o{ ACCOUNTS : denominates
    CURRENCIES ||--o{ EXCHANGE_RATES : quotes
    ACCOUNTS ||--o{ TRANSACTION_ENTRIES : receives
    TRANSACTIONS ||--o{ TRANSACTION_ENTRIES : posts
    TRANSACTIONS ||--o{ PAYMENT_ALLOCATIONS : settles
    CONTACTS ||--o{ ORDERS : customer
    CONTACTS ||--o{ PURCHASE_ORDERS : supplier
    ORDERS ||--o{ ORDER_REVISIONS : revises
    ORDER_REVISIONS ||--o{ ORDER_ITEMS : contains
    ORDERS o|--o{ PAYMENT_SCHEDULES : expects
    PURCHASE_ORDERS o|--o{ PAYMENT_SCHEDULES : expects
    PAYMENT_SCHEDULES o|--o{ PAYMENT_ALLOCATIONS : allocates
    ORDERS ||--o{ PROJECT_COSTS : incurs
    ORDERS ||--o{ RECOGNITION_EVENTS : fulfils
    PURCHASE_ORDERS ||--o{ PURCHASE_ITEMS : contains
    PURCHASE_ORDERS ||--o{ PURCHASE_RECEIPTS : receives
    PURCHASE_ITEMS ||--o{ PURCHASE_RECEIPT_LINES : receives
    PURCHASE_RECEIPTS ||--o{ PURCHASE_RECEIPT_LINES : records
    PURCHASE_RECEIPT_LINES o|--o{ INVENTORY_MOVEMENTS : stocks
    MATERIALS ||--o{ INVENTORY_MOVEMENTS : changes
    MATERIALS ||--o{ INVENTORY_RESERVATIONS : reserves
    ORDERS ||--o{ INVENTORY_RESERVATIONS : requests
    TRANSACTIONS o|--o{ DOCUMENTS : supports
    DOCUMENT_TEMPLATE_VERSIONS ||--o{ DOCUMENTS : renders
```

## 3. 阶段一实体

| 实体 | 主要字段及规则 |
| --- | --- |
| `users`, `sessions` | 唯一管理员、密码哈希；会话的令牌摘要唯一，记录用户、到期及撤销时间。 |
| `settings` | 单账套配置，保存本位币、地区设置、时区、工作室资料及单据策略。数据库外保留运行凭据。用户界面偏好可单独保存。 |
| `currencies` | 唯一币种代码、名称、最小单位小数位、状态。保留本位币、账户币种及交易币种引用。 |
| `accounts` | 名称、账户类型、币种、期初业务日期、状态、备注。期初金额通过唯一的 `opening` 交易分录读取。 |
| `categories` | 唯一分类标识、名称、适用方向、系统分类键、状态。每笔资金来源/分录的统计类型由业务命令确定，显示分类重命名不改变历史经济性质。 |
| `transactions` | 唯一交易编号、业务日期和过账序号、类型、交易原币和金额、原始交易（退款/冲销）、原因、对方、备注。阶段二和三以迁移增加业务外键或核销关系，阶段四接入完整汇率字段。 |
| `transaction_entries` | 交易及账户外键、分录序、角色、带符号的账户币最小单位金额、本位币金额、牌价快照和经济类别。`UNIQUE(transaction_id, line_no)`，账户币种和单位与账户一致。零开账可只保存账户期初日，后续期初记录仍受唯一约束。 |
| `account_reconciliations` | 账户、对账日期/截点、账面与实际余额、差额、原因、可选调整交易。以独立记录保存已确认差异，不覆盖原账户历史。 |
| `command_requests`, `number_sequences`, `audit_logs` | 幂等键、命令类型、规范载荷摘要和结果引用；业务编号序列；审计保存操作者、时间、操作、对象、可追溯差异及原因。 |

## 4. 订单、采购及库存实体

| 实体 | 主要字段及规则 | 阶段 |
| --- | --- | --- |
| `contacts`, `contact_roles` | 统一名称和联系资料、地址、默认币种及付款条件；同一往来单位可具有多个角色，角色组合唯一。客户和供应商状态分别归档。 | 2–3 |
| `orders`, `order_revisions`, `order_items`, `order_deliveries` | 订单主档与唯一编号；生效版本保留合同金额/本位币快照及有效日期；订单明细随版本；交付记录保存日期、范围、凭证及说明。状态变化审计可追溯。 | 2 |
| `payment_schedules` | 客户或供应商计划共用模型，订单/采购外键二选一，金额和币种跟随目标，记录到期日、类型、顺序及来源版本。调整已有计划时保留原计划及核销，跨计划的重新分配用成对差额记录追踪原款项。 | 2–3 |
| `payment_allocations` | 交易、方向、订单/采购/直接费用目标外键三选一，及可选分期项。分别保留目标币金额、对应交易毛额、双方本位币快照。退款核销引用原核销，支持多行。计划须属于同一订单或采购。超额款可记录在关联业务下的未分配头寸，独立于计划余额。 | 2–4 |
| `project_costs`, `recognition_events`, `recognition_costs` | 成本事件含项目、类别、实际发生日、原币/本位币价值、可核销的直接费用义务，或唯一来源库存流水。履约事件引用具体交付批次和合同版本，保存归属日期及收入；单批首次确认唯一，费用分配按来源行结转。后续价款与成本以追加差额事件保存。 | 2–3 |
| `purchase_orders`, `purchase_items`, `purchase_terms_events` | 采购编号、供应商、用途及可选项目、币种、采购日期，物料、数量、单价与分摊费用。生效后的调价、取消或信用额由带生效日期的明细或差额事件保存，保留历史快照。 | 3 |
| `purchase_receipts`, `purchase_receipt_lines`, `purchase_returns` | 收货头及明细关联采购明细，保存验收量、成本基数及快照。入库可引用同一收货行的多条库存流水。退货保留来源、数量、实物动作和供应商信用额关联，各自按实际日期记录。 | 3 |
| `materials` | 唯一物料编号、型号、制造商、分类、规格、单位及精度、位置、供应商与安全库存。数量与库存价值从库存流水读取。 | 3 |
| `inventory_movements` | 物料、业务日期、过账序号、类型、有符号数量与本位币价值、计价前数量/价值快照、可选采购收货行、项目、原领料或更正流水。出入库与对账历史使用同一来源。 | 3 |
| `inventory_reservations`, `reservation_events` | 项目、物料、初始数量、预留及消耗/释放明细。可用数量由现存和未消耗预留派生。预留与关联领料在同一事务消耗。 | 3 |

## 5. 汇率、单据、附件及导入实体

| 实体 | 字段及约束 | 阶段 |
| --- | --- | --- |
| `exchange_rates` | 手工记录 1 单位外币折合的人民币金额，最多 12 位小数。按币种、生效日期和记录序号选取，截至日有同日报价时取最新记录。分录保留原币、已用汇率和本位币金额。 | 4，已上线 |
| `order_settlement_terms` | 将实际收付款流水关联至独立保存的订单币核销金额。订单币、实付币、到账账户币各从对应事实读取。 | 4，已上线 |
| `recognition_events` 外币快照 | 保存交付日汇率、合同币确认额及本位币收入。旧 CNY 记录直接读取原有本位币金额。调整沿用原批次汇率。 | 4，已上线 |
| 汇兑和持有成本查询 | 从资金分录、订单核销及履约快照复算订单结算差额、资金处置损益和外币移动平均持有成本。未实现估值按报告截至日另列。 | 4，已上线 |
| `document_templates`, `document_template_versions` | 模板类型与语言，可选字段和版本化版式/资源；签发过的版本保持可读。 | 2，5 扩展 |
| `documents` | 编号、单据类型、签发日期、模板版本、来源外键、快照版本、内容和版式参数、资源引用、作废原因、被重开单据。收款凭证对同一交易只有一份有效签发件，其他语言或字段组合可在签发前预览。 | 2，5 扩展 |
| `commercial_documents` | 保存报价单、形式发票、付款凭证、送货单及客户对账单的独立快照。报价与形式发票引用订单版本，付款凭证引用资金流水，送货单引用实际交付批次，对账单引用客户并保存截至日。部分唯一索引限制每种来源的有效签发份数，作废件保留。 | 5，已上线 |
| `attachments`, `attachment_links` | 存储键、媒体类型、文件大小、SHA-256 及上传时间，关系明确引用对应流水、订单、采购、物料、模板或已签发单据。签发快照引用的 LOGO/签章可长期重渲染。 | 2–3，5 完善 |
| 物料 CSV 导入 | 复用 `materials` 的唯一物料编号、`command_requests` 的请求幂等及 `audit_logs` 的操作记录。记录内容摘要及预览摘要。确认时在同一事务中重新校验并插入全批。 | 5，已上线 |
| `import_batches`, `import_rows` | 文件摘要、映射版本、预览验证结果、业务来源标识、已提交记录及错误；已确认的导入行按源标识与内容摘要幂等。 | 5 |

## 6. 权威来源、索引及迁移

| 派生指标 | 权威来源 |
| --- | --- |
| 实际账户余额 | `transaction_entries` 的期初与有效账户增减，退款及冲销以带符号分录参与汇总。 |
| 订单/采购生效金额、付款计划 | 对应生效合同版本或条款明细；分期从有效计划及调整记录计算。 |
| 累计收付及待收待付 | `payment_allocations` 加合同与计划。采购另按已验收收货和供应商已确认的费用、信用额计算已发生应付。 |
| 实物库存、库存价值、可用量 | `inventory_movements` 数量与价值，结合未消耗 `reservation_events` 计算可用量。 |
| 项目发生额及已确认利润 | `project_costs` 为发生额明细，`recognition_events` 为确认及差额。项目成本中由领退料派生的事件必须唯一引用库存流水。 |
| 历史单据显示 | `documents` 的已签发快照、固定模板版本及不可变资源。 |

- 最小查询索引覆盖资金的 `(account_id, business_date, posting_seq)`，库存的 `(material_id, business_date, posting_seq)`，核销目标、计划到期日、往来单位、来源交易/流水和单据号。需要从父表读取的日期和序号可写入分录作为不可变索引字段，并在事务中复制及校验。
- 约束覆盖账户期初记录、每来源领退料成本、同一请求、单据版本与有效凭证等唯一性。退款/退料总额、收货累计和预留消耗需持写锁校验。已过账行允许用相反符号的后续行修正，关联的业务事实继续参与可追溯统计。
- 阶段一建安全、账套、资金、编号、审计及多币种基础字段。阶段二到五按以上实体增量迁移。每批迁移在空库和上一版数据库验证。需要重算的派生数据通过可重复程序重建，保留迁移前备份、原始历史及唯一来源。

第三阶段以 `purchase_receipts` 记录单采购明细的每次验收，`inventory_movements.receipt_id` 对应分次入库与采购退货。`purchase_price_changes` 与 `purchase_receipt_adjustments` 保留价差及待入库调整。供应商贷项和实际款项分别由 `purchase_credit_notes` 与 `purchase_payments` 保存。盘点快照使用 `inventory_counts`，预留在 `inventory_reservations` 中追加变动事件。
