import type { Sqlite } from "../db/database";

export type SearchHit = { id: string; label: string; detail: string; kind: string; href: string };

const sources = [
  { kind: "订单", columns: "o.id,o.name AS label,o.number AS detail", table: "orders o", match: ["o.name", "o.number"], order: "o.business_date DESC,o.number DESC", link: (id: string) => `/orders/${id}` },
  { kind: "采购", columns: "p.id,p.number AS label,c.name AS detail", table: "purchase_orders p JOIN contacts c ON c.id=p.supplier_id", match: ["p.number", "c.name"], order: "p.business_date DESC,p.number DESC", link: (id: string) => `/purchases?id=${id}` },
  { kind: "客户", columns: "c.id,c.name AS label,c.person AS detail", table: "contacts c JOIN contact_roles r ON r.contact_id=c.id AND r.role='customer'", match: ["c.name", "c.person", "c.email"], order: "r.archived,c.name", link: (id: string) => `/customers?id=${id}` },
  { kind: "供应商", columns: "c.id,c.name AS label,c.person AS detail", table: "contacts c JOIN contact_roles r ON r.contact_id=c.id AND r.role='supplier'", match: ["c.name", "c.person", "c.email"], order: "r.archived,c.name", link: (id: string) => `/suppliers?id=${id}` },
  { kind: "物料", columns: "m.id,m.name AS label,m.sku AS detail", table: "materials m", match: ["m.name", "m.sku", "m.model"], order: "m.archived,m.sku", link: (id: string) => `/inventory?id=${id}` },
  { kind: "资金流水", columns: "t.number AS id,t.number AS label,t.business_date AS detail", table: "transactions t", match: ["t.number"], order: "t.business_date DESC,t.seq DESC", link: (id: string) => `/flows?number=${encodeURIComponent(id)}` },
  { kind: "收款凭证", columns: "r.id,r.number AS label,r.issued_date AS detail", table: "receipts r", match: ["r.number"], order: "r.issued_date DESC,r.number DESC", link: (id: string) => `/receipts/${id}` },
  { kind: "商业单据", columns: "d.id,d.number AS label,d.issued_date AS detail", table: "commercial_documents d", match: ["d.number"], order: "d.issued_date DESC,d.number DESC", link: (id: string) => `/commercial/${id}` },
];

export function searchWorkspace(sql: Sqlite, raw: string): SearchHit[] {
  const input = raw.trim().slice(0, 120);
  if (!input) return [];
  const term = `%${input.replace(/[\\%_]/g, "\\$&")}%`;
  return sources.flatMap((source) => {
    const conditions = source.match.map((column) => `${column} LIKE @term ESCAPE '\\'`).join(" OR ");
    return sql.prepare<{ term: string }, Omit<SearchHit, "kind" | "href">>(`
      SELECT ${source.columns} FROM ${source.table} WHERE ${conditions} ORDER BY ${source.order} LIMIT 5
    `).all({ term }).map((row) => ({ ...row, kind: source.kind, href: source.link(row.id) }));
  });
}
