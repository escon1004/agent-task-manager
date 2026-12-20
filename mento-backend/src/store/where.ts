import type { FieldMeta, ModelMeta, Row } from './meta';

/**
 * Loads the rows a relation field points at: to-one → Row | null, to-many → Row[].
 * Given by the store so the matcher can follow relation filters (some / none / every / is / isNot / { field: ... }).
 */
export type RelResolver = (m: ModelMeta, row: Row, field: FieldMeta) => Promise<Row | Row[] | null>;

/**
 * Does `row` (of model `m`) satisfy a Prisma `where`? Must behave like Prisma for every operator Mento uses
 * (docs/redis-store-inventory.md). TODO(mistral): full implementation + tests in test/store/where.spec.ts.
 */
export async function matchWhere(m: ModelMeta, row: Row, where: any, rel: RelResolver): Promise<boolean> {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) continue;
    const f = m.byName.get(k);
    if (!f || f.kind === 'object' || (v !== null && typeof v === 'object' && !(v instanceof Date))) throw new Error(`matchWhere: ${m.name}.${k} not implemented yet`);
    if (!sameValue(row[k], v)) return false;
  }
  return true;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) return a != null && b != null && new Date(a as any).getTime() === new Date(b as any).getTime();
  return (a ?? null) === (b ?? null);
}

/**
 * Sorts rows like Prisma `orderBy` (object or array of objects; 'asc' | 'desc'; nulls first on asc like SQLite).
 * TODO(mistral): full implementation + tests in test/store/order.spec.ts.
 */
export function sortRows(_m: ModelMeta, rows: Row[], orderBy: any): Row[] {
  if (!orderBy) return rows;
  const list = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const o of list) {
      const [k, dir] = Object.entries(o)[0] as [string, string];
      const x = a[k] instanceof Date ? a[k].getTime() : a[k];
      const y = b[k] instanceof Date ? b[k].getTime() : b[k];
      if (x === y) continue;
      const c = x == null ? -1 : y == null ? 1 : x < y ? -1 : 1;
      return dir === 'desc' ? -c : c;
    }
    return 0;
  });
}
