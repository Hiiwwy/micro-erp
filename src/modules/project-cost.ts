import { randomUUID } from "node:crypto";
import type { Sqlite } from "../db/database";
import { BusinessError } from "../domain/money";

export type CostSource = { id: string; amount_minor: bigint; inventory_issue_id: string | null };

export function netCost(sql: Sqlite, cost: CostSource) {
  if (!cost.inventory_issue_id) return cost.amount_minor;
  return sql.prepare<[string], { value_minor: bigint }>("SELECT value_minor FROM inventory_movements WHERE original_id=? AND kind='return'")
    .all(cost.inventory_issue_id).reduce((amount, row) => amount - row.value_minor, cost.amount_minor);
}

export function trimMaterialRecognition(sql: Sqlite, issueId: string, date: string) {
  const cost = sql.prepare<[string], CostSource & { order_id: string }>("SELECT * FROM project_costs WHERE inventory_issue_id=?").get(issueId);
  if (!cost) return;
  const sources = sql.prepare<[string], { delivery_id: string; amount_minor: bigint; business_date: string }>(`SELECT e.delivery_id,c.amount_minor,e.business_date
    FROM recognition_costs c JOIN recognition_events e ON e.id=c.event_id WHERE c.cost_id=? ORDER BY e.business_date DESC,e.seq DESC`).all(cost.id);
  if (sources.some((line) => line.business_date > date)) throw new BusinessError("退料日期不能早于该领料已有的履约结转");
  let excess = sources.reduce((sum, line) => sum + line.amount_minor, 0n) - netCost(sql, cost);
  if (excess <= 0n) return;
  const revision = sql.prepare<[string], { id: string }>("SELECT id FROM order_revisions WHERE order_id=? ORDER BY seq DESC LIMIT 1").get(cost.order_id)!;
  const batches = new Map<string, bigint>();
  for (const line of sources) batches.set(line.delivery_id, (batches.get(line.delivery_id) || 0n) + line.amount_minor);
  const event = sql.prepare(`INSERT INTO recognition_events (id,delivery_id,revision_id,business_date,kind,revenue_minor,note)
    VALUES (?,?,?,?,'adjustment',0,'项目退料冲减已结转材料成本')`);
  for (const [batch, amount] of batches) {
    if (excess === 0n) break;
    if (amount <= 0n) continue;
    const portion = excess < amount ? excess : amount;
    const id = randomUUID();
    event.run(id, batch, revision.id, date);
    sql.prepare("INSERT INTO recognition_costs VALUES (?,?,?)").run(id, cost.id, -portion);
    excess -= portion;
  }
}
