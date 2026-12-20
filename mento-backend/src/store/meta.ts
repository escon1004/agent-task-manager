import { PrismaClient } from '@prisma/client';

/** Field metadata, as Prisma's runtime data model gives it (only what the store needs). */
export interface FieldMeta {
  name: string;
  kind: 'scalar' | 'object' | 'enum';
  type: string;
  isList: boolean;
  isRequired: boolean;
  isId: boolean;
  isUnique: boolean;
  isUpdatedAt: boolean;
  hasDefaultValue: boolean;
  default?: { name: string; args: unknown[] } | string | number | boolean;
  relationName?: string;
  relationFromFields?: string[];
  relationToFields?: string[];
  relationOnDelete?: string;
}

export interface ModelMeta {
  name: string;
  fields: FieldMeta[];
  byName: Map<string, FieldMeta>;
  /** primary key field names (one, or several for @@id) */
  pk: string[];
  /** unique keys: single @unique fields and @@unique groups (pk excluded) */
  uniques: string[][];
  /** scalar FK fields (single-field relationFromFields): indexed for equality lookups */
  indexed: string[];
}

export type Row = Record<string, any>;

let cache: Map<string, ModelMeta> | null = null;

/**
 * Models are read from the generated Prisma client's runtime data model, so the Redis store always follows
 * prisma/schema.prisma without a hand-written list. (_runtimeDataModel is internal to Prisma 6; pinned via package-lock.)
 */
export function models(): Map<string, ModelMeta> {
  if (cache) return cache;
  const dm = (new PrismaClient() as any)._runtimeDataModel as { models: Record<string, any> };
  cache = new Map();
  for (const [name, m] of Object.entries(dm.models)) {
    const fields = m.fields as FieldMeta[];
    const pk: string[] = m.primaryKey?.fields ?? fields.filter((f) => f.isId).map((f) => f.name);
    const uniques: string[][] = [
      ...fields.filter((f) => f.isUnique).map((f) => [f.name]),
      ...((m.uniqueFields as string[][]) ?? []),
    ];
    const indexed = [...new Set(fields.filter((f) => f.kind === 'object' && f.relationFromFields?.length === 1).map((f) => f.relationFromFields![0]))];
    cache.set(name, { name, fields, byName: new Map(fields.map((f) => [f.name, f])), pk, uniques, indexed });
  }
  return cache;
}

export function model(name: string): ModelMeta {
  const m = models().get(name);
  if (!m) throw new Error(`unknown model ${name}`);
  return m;
}

/** prisma.projectMember → ProjectMember */
export const modelOfDelegate = (delegate: string) => [...models().keys()].find((n) => n[0].toLowerCase() + n.slice(1) === delegate) ?? null;

/** The relation field on the other model that pairs with `f` (same relationName). */
export function opposite(m: ModelMeta, f: FieldMeta): FieldMeta {
  const t = model(f.type);
  const o = t.fields.find((x) => x.kind === 'object' && x.relationName === f.relationName && !(t.name === m.name && x.name === f.name));
  if (!o) throw new Error(`no opposite for ${m.name}.${f.name}`);
  return o;
}

/** JSON in Redis → row with Date objects for DateTime fields. */
export function decode(m: ModelMeta, json: string | null): Row | null {
  if (json == null) return null;
  const row = JSON.parse(json) as Row;
  for (const f of m.fields) if (f.type === 'DateTime' && f.kind === 'scalar' && row[f.name] != null) row[f.name] = new Date(row[f.name]);
  return row;
}

export const encode = (row: Row) => JSON.stringify(row);

export const pkOf = (m: ModelMeta, row: Row) => m.pk.map((k) => String(row[k])).join('|');
