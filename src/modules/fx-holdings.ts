import type { Sqlite } from "../db/database";
import { cnyEquivalent } from "../domain/currency";
import { proportional } from "../domain/quantity";
import { rateAsOf } from "./currencies";

type Entry = { id: string; date: string; account: string; name: string; currency: string; digits: bigint; quantity: bigint; value: bigint; kind: string };
type Holding = { account: string; name: string; currency: string; digits: number; quantity: bigint; cost: bigint; realized: bigint };

function removeCost(holding: Holding, quantity: bigint) {
  const cost = proportional(holding.cost, quantity, holding.quantity);
  holding.quantity -= quantity;
  holding.cost -= cost;
  return cost;
}

function isExternalGrossCredit(line: Entry) {
  return line.quantity > 0n && ["income", "other", "owner"].includes(line.kind);
}

export function holdingReport(sql: Sqlite, start: string, end: string) {
  const positions = new Map<string, Holding>();
  const lines = sql.prepare<[string], Entry>(`
    SELECT t.id,t.business_date AS date,e.account_id AS account,a.name,e.currency,c.minor_digits AS digits,
      e.amount_minor AS quantity,e.base_amount_minor AS value,e.economic_kind AS kind
    FROM transactions t JOIN transaction_entries e ON e.transaction_id=t.id
    JOIN accounts a ON a.id=e.account_id JOIN currencies c ON c.code=e.currency
    WHERE t.business_date<=? AND EXISTS(SELECT 1 FROM transaction_entries fx WHERE fx.transaction_id=t.id AND fx.currency<>'CNY')
    ORDER BY t.business_date,t.seq,e.line_no
  `).iterate(end);

  function position(line: Entry) {
    const stored = positions.get(line.account);
    if (stored) return stored;
    const next: Holding = {
      account: line.account, name: line.name, currency: line.currency, digits: Number(line.digits), quantity: 0n, cost: 0n, realized: 0n,
    };
    positions.set(line.account, next);
    return next;
  }

  function settle(entries: Entry[]) {
    const source = entries.find((row) => row.kind === "principal" && row.quantity < 0n);
    const target = entries.find((row) => row.kind === "principal" && row.quantity > 0n);
    if (source && target) {
      const carry = source.currency === "CNY" ? -source.quantity : removeCost(position(source), -source.quantity);
      const cross = source.currency !== target.currency;
      if (cross && source.currency !== "CNY" && source.date >= start) position(source).realized += target.value - carry;
      if (target.currency !== "CNY") {
        const holding = position(target);
        holding.quantity += target.quantity;
        holding.cost += !cross || source.currency === "CNY" ? carry : target.value;
      }
    }
    for (const line of entries) {
      if (line.currency === "CNY" || line.kind === "principal") continue;
      const holding = position(line);
      if (line.quantity >= 0n) {
        holding.quantity += line.quantity;
        holding.cost += line.value;
        continue;
      }
      const withheld = line.kind === "fee" && entries.some((other) => other.account === line.account && isExternalGrossCredit(other));
      if (withheld) {
        holding.quantity += line.quantity;
        holding.cost += line.value;
        continue;
      }
      const carry = removeCost(holding, -line.quantity);
      if (line.kind !== "adjustment" && line.date >= start) holding.realized += -line.value - carry;
    }
  }

  let group: Entry[] = [];
  for (const line of lines) {
    if (group.length && group[0].id !== line.id) {
      settle(group);
      group = [];
    }
    group.push(line);
  }
  if (group.length) settle(group);
  return [...positions.values()].map((row) => {
    const quote = rateAsOf(sql, row.currency, end);
    const valuation = !row.quantity ? 0n : quote ? cnyEquivalent(row.quantity, row.digits, quote.rate) : null;
    return { ...row, quote, valuation, unrealized: valuation === null ? null : valuation - row.cost };
  });
}
