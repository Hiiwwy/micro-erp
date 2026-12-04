import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { orm, type Sqlite } from "../db/database";
import { accounts, categories } from "../db/schema";
import { cashCommand, type AccountInput, type CashCommand, type CashInput, type TransactionKind } from "../domain/funds";
import { cnyEquivalent, parseCurrencyAmount } from "../domain/currency";
import { BusinessError, checkBusinessDate, MAX_MINOR } from "../domain/money";
import { nextNumber, runCommand } from "./commands";
import { currencies, currency, storeCurrency, storeRate, transactionRate } from "./currencies";

type EntryKind = "opening" | "income" | "expense" | "other" | "principal" | "fee" | "owner" | "adjustment";
type Snapshot = { currency: string; rate: string; base: bigint };
type Entry = { accountId: string; amount: bigint; economicKind: EntryKind; snapshot?: Snapshot };
type Posting = { kind: TransactionKind; date: string; amount: bigint; currency?: string; note: string; category?: string; original?: string; entries: Entry[] };
type Command<T extends CashCommand["type"]> = Extract<CashCommand, { type: T }>;

function account(sql: Sqlite, id: string) {
  const result = orm(sql).select().from(accounts).where(eq(accounts.id, id)).get();
  if (!result) throw new BusinessError("找不到资金账户");
  return result;
}

function validateCategory(sql: Sqlite, id: string, direction: "in" | "out") {
  const selected = orm(sql).select().from(categories).where(eq(categories.id, id)).get();
  if (!selected || selected.direction !== direction || selected.status !== "active") {
    throw new BusinessError("请选择相符且可用的分类");
  }
}

export function accountBalance(sql: Sqlite, id: string, date: string) {
  const found = sql.prepare<[string, string], { amount_minor: bigint }>(`
    SELECT e.amount_minor FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id
    WHERE e.account_id=? AND t.business_date<=?
  `).all(id, date);
  return found.reduce((sum, row) => sum + row.amount_minor, 0n);
}

function validateRunningBalance(sql: Sqlite, id: string) {
  const rows = sql.prepare<[string], { delta: bigint }>(`
    SELECT SUM(e.amount_minor) AS delta FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id
    WHERE e.account_id=? GROUP BY t.seq ORDER BY t.business_date, t.seq
  `).iterate(id);
  let balance = 0n;
  for (const row of rows) {
    balance += row.delta;
    if (balance < 0n) throw new BusinessError("该操作会使账户在当前或历史日期出现负余额");
    if (balance > MAX_MINOR) throw new BusinessError("账户余额超过可入账范围");
  }
}

export function post(sql: Sqlite, posting: Posting) {
  if (!sql.inTransaction) throw new Error("资金过账需要活动事务");
  checkBusinessDate(posting.date);
  const selected = new Map([...new Set(posting.entries.map((entry) => entry.accountId))].map((id) => [id, account(sql, id)]));
  for (const target of selected.values()) {
    if (target.currency !== "CNY" && sql.prepare(`SELECT 1 FROM transaction_entries e JOIN transactions t ON t.id=e.transaction_id
      WHERE e.account_id=? AND t.business_date>? LIMIT 1`).get(target.id, posting.date)) {
      throw new BusinessError("外币入账日期不能早于该账户最新流水，以保留已确定的移动平均持有成本");
    }
  }
  const totals = new Map<string, bigint>();
  const lines = posting.entries.map((entry) => {
    const target = selected.get(entry.accountId)!;
    const snapshot = entry.snapshot || { currency: "CNY", rate: "1", base: entry.amount };
    if (target.status !== "active") throw new BusinessError("该账户已归档，请先重新启用");
    if (target.currency !== snapshot.currency) throw new BusinessError("该业务需要与资金账户币种一致的入账金额");
    if (posting.date < target.openingDate) throw new BusinessError("业务日期不能早于账户期初日期");
    if (snapshot.base > MAX_MINOR || snapshot.base < -MAX_MINOR) throw new BusinessError("本位币折算金额超过可入账范围");
    totals.set(entry.accountId, (totals.get(entry.accountId) || 0n) + entry.amount);
    return { ...entry, ...snapshot };
  });
  for (const delta of totals.values()) {
    if (delta > MAX_MINOR || delta < -MAX_MINOR) throw new BusinessError("同时过账的账户增减超出范围");
  }

  const number = nextNumber(sql, "TX", posting.date);
  const id = randomUUID();
  sql.prepare(`INSERT INTO transactions (id,number,business_date,created_at,kind,original_currency,original_minor,category_id,original_id,note)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, number, posting.date, new Date().toISOString(), posting.kind,
    posting.currency || "CNY", posting.amount, posting.category || null, posting.original || null, posting.note);
  const insert = sql.prepare(`INSERT INTO transaction_entries VALUES (?,?,?,?,?,?,?,?)`);
  lines.forEach((line, index) => insert.run(id, index + 1, line.accountId, line.currency, line.amount, line.base, line.rate, line.economicKind));
  for (const accountId of selected.keys()) validateRunningBalance(sql, accountId);
  return { id, label: number };
}

export function quoteEntry(sql: Sqlite, code: string, date: string, entered?: string) {
  const { digits } = currency(sql, code);
  const rate = transactionRate(sql, code, date, entered);
  return (amount: bigint): Snapshot => ({ currency: code, rate, base: cnyEquivalent(amount, digits, rate) });
}

function createAccount(sql: Sqlite, input: AccountInput) {
  checkBusinessDate(input.date);
  const amount = parseCurrencyAmount(input.amount, currency(sql, input.currency).digits);
  const database = orm(sql);
  if (database.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, input.name)).get()) {
    throw new BusinessError("账户名称已存在");
  }
  const id = randomUUID();
  database.insert(accounts).values({ id, name: input.name, type: input.accountType, currency: input.currency, openingDate: input.date, note: input.note, status: "active" }).run();
  if (amount > 0n) post(sql, { kind: "opening", date: input.date, amount, currency: input.currency, note: "账户期初", entries: [{ accountId: id, amount, economicKind: "opening", snapshot: quoteEntry(sql, input.currency, input.date, input.rate)(amount) }] });
  return { id, label: input.name };
}

const cashNature = {
  income: { sign: 1n, economic: "income" }, expense: { sign: -1n, economic: "expense" },
  other_in: { sign: 1n, economic: "other" }, other_out: { sign: -1n, economic: "other" },
  owner_in: { sign: 1n, economic: "owner" }, owner_out: { sign: -1n, economic: "owner" },
} as const;

function postCash(sql: Sqlite, input: CashInput) {
  const source = account(sql, input.accountId);
  const { digits } = currency(sql, source.currency);
  const amount = parseCurrencyAmount(input.amount, digits);
  const fee = input.fee ? parseCurrencyAmount(input.fee, digits) : 0n;
  if (amount === 0n) throw new BusinessError("交易金额须大于零");
  const snapshot = quoteEntry(sql, source.currency, input.date, input.rate);
  if (input.kind === "transfer") {
    if (!input.targetId || input.targetId === input.accountId) throw new BusinessError("请选择不同的转出和转入账户");
    if (input.categoryId) throw new BusinessError("账户转账无需经营分类");
    const target = account(sql, input.targetId);
    const exchange = source.currency !== target.currency;
    if (exchange && !input.targetAmount) throw new BusinessError("换汇须填写目标账户的实际转入本金");
    const incoming = exchange ? parseCurrencyAmount(input.targetAmount, currency(sql, target.currency).digits) : amount;
    if (incoming === 0n) throw new BusinessError("转入本金须大于零");
    const incomingSnapshot = exchange ? quoteEntry(sql, target.currency, input.date, input.targetRate)(incoming) : snapshot(incoming);
    const entries: Entry[] = [
      { accountId: input.accountId, amount: -amount, economicKind: "principal", snapshot: snapshot(-amount) },
      { accountId: input.targetId, amount: incoming, economicKind: "principal", snapshot: incomingSnapshot },
    ];
    if (fee > 0n) entries.push({ accountId: input.accountId, amount: -fee, economicKind: "fee", snapshot: snapshot(-fee) });
    return post(sql, { kind: input.kind, date: input.date, amount, currency: source.currency, note: input.note, entries });
  }

  const nature = cashNature[input.kind];
  if (input.kind === "income" || input.kind === "expense") {
    validateCategory(sql, input.categoryId, nature.sign > 0n ? "in" : "out");
  } else if (input.categoryId) {
    if (nature.economic === "owner") throw new BusinessError("个人资金无需经营分类");
    validateCategory(sql, input.categoryId, nature.sign > 0n ? "in" : "out");
  }
  if (input.targetId) throw new BusinessError("这类交易只涉及一个资金账户");
  if (nature.sign > 0n && fee > amount) throw new BusinessError("手续费不能大于收款金额");
  const entries: Entry[] = [{ accountId: input.accountId, amount: nature.sign * amount, economicKind: nature.economic, snapshot: snapshot(nature.sign * amount) }];
  if (fee > 0n) entries.push({ accountId: input.accountId, amount: -fee, economicKind: "fee", snapshot: snapshot(-fee) });
  return post(sql, { kind: input.kind, date: input.date, amount, currency: source.currency, note: input.note, category: input.categoryId, entries });
}

function reverse(sql: Sqlite, input: Command<"reverse">) {
  if (sql.prepare("SELECT 1 FROM purchase_payments WHERE transaction_id=?").get(input.id)) throw new BusinessError("该流水已关联采购，请在采购单中办理结算更正");
  if (sql.prepare("SELECT 1 FROM order_payments WHERE transaction_id=? UNION ALL SELECT 1 FROM project_cost_payments WHERE transaction_id=?").get(input.id, input.id)) {
    throw new BusinessError("该流水已关联项目，请在订单详情处理相关款项");
  }
  const original = sql.prepare<[string], { kind: TransactionKind; business_date: string; original_minor: bigint; original_currency: string; category_id: string | null }>(
    "SELECT kind,business_date,original_minor,original_currency,category_id FROM transactions WHERE id=?",
  ).get(input.id);
  if (!original || original.kind === "opening" || original.kind === "reversal") throw new BusinessError("这笔流水不能直接冲销");
  if (input.date < original.business_date) throw new BusinessError("冲销日期不能早于原交易日期");
  if (sql.prepare("SELECT 1 FROM transactions WHERE original_id=?").get(input.id)) throw new BusinessError("该交易已冲销");
  const entries = sql.prepare<[string], Entry & Snapshot>(`SELECT account_id AS accountId,-amount_minor AS amount,economic_kind AS economicKind,
    currency,rate,-base_amount_minor AS base FROM transaction_entries WHERE transaction_id=? ORDER BY line_no`).all(input.id)
    .map(({ currency, rate, base, ...line }) => ({ ...line, snapshot: { currency, rate, base } }));
  return post(sql, { kind: "reversal", date: input.date, amount: original.original_minor, currency: original.original_currency, note: input.note, category: original.category_id || undefined, original: input.id, entries });
}

function reconcile(sql: Sqlite, input: Command<"reconcile">) {
  checkBusinessDate(input.date);
  const selected = account(sql, input.accountId);
  if (selected.status !== "active" || input.date < selected.openingDate) throw new BusinessError("账户状态或对账日期无效");
  const book = accountBalance(sql, input.accountId, input.date);
  const actual = parseCurrencyAmount(input.amount, currency(sql, selected.currency).digits);
  const delta = actual - book;
  const adjustment = delta !== 0n && input.adjust ? post(sql, {
    kind: "adjustment", date: input.date, amount: delta < 0n ? -delta : delta, currency: selected.currency, note: input.note,
    entries: [{ accountId: input.accountId, amount: delta, economicKind: "adjustment", snapshot: quoteEntry(sql, selected.currency, input.date, input.rate)(delta) }],
  }) : null;
  const id = randomUUID();
  sql.prepare("INSERT INTO reconciliations VALUES (?,?,?,?,?,?,?,?)").run(id, input.accountId, input.date, book, actual,
    input.note, adjustment?.id || null, new Date().toISOString());
  return { id, label: adjustment?.label || selected.name };
}

function execute(sql: Sqlite, input: CashCommand): { id: string; label: string } {
  const database = orm(sql);
  switch (input.type) {
    case "create_account": return createAccount(sql, input);
    case "post_cash": return postCash(sql, input);
    case "create_currency": return storeCurrency(sql, input);
    case "save_rate": return storeRate(sql, input);
    case "reconcile": return reconcile(sql, input);
    case "reverse": return reverse(sql, input);
    case "edit_account": {
      account(sql, input.id);
      if (sql.prepare("SELECT 1 FROM accounts WHERE name=? AND id<>?").get(input.name, input.id)) {
        throw new BusinessError("账户名称已存在");
      }
      database.update(accounts).set({ name: input.name, type: input.accountType, note: input.note }).where(eq(accounts.id, input.id)).run();
      return { id: input.id, label: input.name };
    }
    case "account_status": {
      const selected = account(sql, input.id);
      if (input.status === "archived") {
        const latest = sql.prepare<[string], { book_minor: bigint; actual_minor: bigint; adjustment_id: string | null; reversed: bigint }>(`
          SELECT r.book_minor,r.actual_minor,r.adjustment_id,EXISTS(SELECT 1 FROM transactions t WHERE t.original_id=r.adjustment_id) AS reversed
          FROM reconciliations r WHERE r.account_id=? ORDER BY business_date DESC, created_at DESC, rowid DESC LIMIT 1
        `).get(input.id);
        if (latest && latest.book_minor !== latest.actual_minor && (!latest.adjustment_id || latest.reversed)) {
          throw new BusinessError("请先处理最近一次对账差异，再归档账户");
        }
      }
      database.update(accounts).set({ status: input.status }).where(eq(accounts.id, input.id)).run();
      return { id: input.id, label: selected.name };
    }
    case "create_category": {
      const duplicate = sql.prepare("SELECT 1 FROM categories WHERE name=? AND direction=?").get(input.name, input.direction);
      if (duplicate) throw new BusinessError("该方向下已存在同名分类");
      const id = randomUUID();
      database.insert(categories).values({ id, name: input.name, direction: input.direction, status: "active" }).run();
      return { id, label: input.name };
    }
    case "rename_category": {
      const selected = database.select().from(categories).where(eq(categories.id, input.id)).get();
      if (!selected) throw new BusinessError("找不到分类");
      const duplicate = sql.prepare("SELECT 1 FROM categories WHERE name=? AND direction=? AND id<>?").get(input.name, selected.direction, selected.id);
      if (duplicate) throw new BusinessError("该方向下已存在同名分类");
      database.update(categories).set({ name: input.name }).where(eq(categories.id, input.id)).run();
      return { id: input.id, label: input.name };
    }
    case "category_status": {
      const selected = database.select().from(categories).where(eq(categories.id, input.id)).get();
      if (!selected) throw new BusinessError("找不到分类");
      database.update(categories).set({ status: input.status }).where(eq(categories.id, input.id)).run();
      return { id: input.id, label: selected.name };
    }
  }
}

export function runCashCommand(sql: Sqlite, key: string, raw: unknown) {
  const input = cashCommand.parse(raw);
  return runCommand(sql, key, input, () => execute(sql, input));
}

export function listAccounts(sql: Sqlite) {
  return orm(sql).select().from(accounts).orderBy(asc(accounts.name)).all();
}

export function listCategories(sql: Sqlite) {
  return orm(sql).select().from(categories).orderBy(asc(categories.direction), asc(categories.name)).all();
}

export function accountCurrency(sql: Sqlite, id: string) {
  return currency(sql, account(sql, id).currency);
}

export function cashAccounts(sql: Sqlite) {
  const digits = new Map(currencies(sql).map((row) => [row.code, row.digits]));
  return listAccounts(sql).filter(({ status }) => status === "active").map((row) => ({
    id: row.id, name: row.name, currency: row.currency, digits: digits.get(row.currency)!,
  }));
}
