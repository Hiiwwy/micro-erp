import { customType, sqliteTable, text } from "drizzle-orm/sqlite-core";

const minor = customType<{ data: bigint; driverData: bigint }>({ dataType: () => "integer" });

export const accounts = sqliteTable("accounts", {
  id: text().primaryKey(),
  name: text().notNull(),
  type: text().notNull(),
  currency: text().notNull(),
  openingDate: text("opening_date").notNull(),
  status: text({ enum: ["active", "archived"] }).notNull(),
  note: text().notNull(),
});

export const categories = sqliteTable("categories", {
  id: text().primaryKey(),
  name: text().notNull(),
  direction: text({ enum: ["in", "out"] }).notNull(),
  status: text({ enum: ["active", "archived"] }).notNull(),
});

export const entries = sqliteTable("transaction_entries", {
  transactionId: text("transaction_id").notNull(),
  accountId: text("account_id").notNull(),
  amount: minor("amount_minor").notNull(),
  economicKind: text("economic_kind").notNull(),
});
