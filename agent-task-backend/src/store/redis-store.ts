import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { fromHash, model, modelOfDelegate, models, opposite, pkOf, toHash, type FieldMeta, type ModelMeta, type Row } from './meta';
import { matchWhere, sameValue, sortRows } from './where';

/**
 * Prisma-shaped data access on Redis (docs/SERVER_PLAN.md §1). The service talks only to Redis. Key layout and commit
 * rules follow the common-dataware / BASO data-layer design so this store can later be swapped for that library:
 *
 *   ch:{agent-task}:t:<Model>:<pk>              row HASH (pk = id, or "a|b|c" for @@id)
 *   ch:{agent-task}:all:<Model>                 SET of pks
 *   ch:{agent-task}:ix:<Model>:<field>:<value>  SET of pks, single-field foreign keys (equality lookups; Agent Task Manager-specific)
 *   ch:{agent-task}:u:<Model>:<f1,f2>:<v1|v2>   pk, for @unique / @@unique
 *   ch:{agent-task}:id:<Model>                  autoincrement counter
 *   ch:{agent-task}:meta                        HASH: seq (gap-free commit number), loaded_at, loaded_seq
 *   ch:{agent-task}:wal                         STREAM { seq, ch: JSON [{ t, k, op: 'u'|'d', v }] } → Postgres persister
 *
 * Every write is one Lua commit: unique checks, row/index changes, seq+1 and the wal entry happen atomically.
 * (Single Redis instance, no cluster: the script also touches keys it computes.)
 */
export const C = 'ch:{agent-task}:';
export const K = {
  row: (m: string, pk: string) => `${C}t:${m}:${pk}`,
  all: (m: string) => `${C}all:${m}`,
  ix: (m: string, f: string, v: unknown) => `${C}ix:${m}:${f}:${v instanceof Date ? v.toISOString() : v}`,
  u: (m: string, fs: string[], vs: unknown[]) => `${C}u:${m}:${fs.join(',')}:${vs.map((v) => (v instanceof Date ? v.toISOString() : String(v))).join('|')}`,
  id: (m: string) => `${C}id:${m}`,
  meta: `${C}meta`,
  wal: `${C}wal`,
};

/** ARGV[1] = JSON { checks: [[key, pk, label]], ops: [[op, key, arg]], wal: string|null } → seq (0 when wal is null) */
const COMMIT_LUA = `
local p = cjson.decode(ARGV[1])
for _, c in ipairs(p.checks) do
  local owner = redis.call('GET', c[1])
  if owner and owner ~= c[2] then return redis.error_reply('P2002 ' .. c[3]) end
end
for _, o in ipairs(p.ops) do
  local op, key = o[1], o[2]
  if op == 'hset' then
    redis.call('DEL', key)
    if #o[3] > 0 then redis.call('HSET', key, unpack(o[3])) end
  elseif op == 'del' then redis.call('DEL', key)
  elseif op == 'set' then redis.call('SET', key, o[3])
  elseif op == 'sadd' then redis.call('SADD', key, o[3])
  elseif op == 'srem' then redis.call('SREM', key, o[3])
  end
end
if p.wal and p.wal ~= cjson.null then
  local seq = redis.call('HINCRBY', KEYS[1], 'seq', 1)
  redis.call('XADD', KEYS[2], '*', 'seq', seq, 'ch', p.wal)
  return seq
end
return 0`;

/** Error shaped like Prisma's known request errors, so existing `e.code === 'P2002'` checks keep working. */
export class StoreError extends Error {
  constructor(
    public code: 'P2002' | 'P2025' | 'P2003',
    message: string,
    public meta: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PrismaClientKnownRequestError';
  }
}

type Args = Record<string, any>;

export class RedisStore {
  private delegates = new Map<string, ModelDelegate>();

  constructor(readonly redis: Redis) {
    // prisma.task, prisma.projectMember, ... like PrismaClient
    return new Proxy(this, {
      get: (t, k: string | symbol) => {
        if (typeof k === 'string' && !(k in t)) {
          const name = modelOfDelegate(k);
          if (name) return t.delegate(name);
        }
        return (t as any)[k];
      },
    });
  }

  delegate(name: string): ModelDelegate {
    let d = this.delegates.get(name);
    if (!d) this.delegates.set(name, (d = new ModelDelegate(this, model(name))));
    return d;
  }

  /** Array form runs the promises in order; function form gets this store as `tx` (no isolation: single writer). */
  async $transaction<T>(arg: ((tx: RedisStore) => Promise<T>) | Promise<any>[]): Promise<any> {
    if (typeof arg === 'function') return arg(this);
    const out = [];
    for (const p of arg) out.push(await p);
    return out;
  }

  async $connect() {}
  async $disconnect() {}

  // ------------------------------------------------------------------ low level (used by delegates)
  async loadMany(m: ModelMeta, pks: string[]): Promise<Row[]> {
    if (!pks.length) return [];
    const pipe = this.redis.pipeline();
    for (const k of pks) pipe.hgetall(K.row(m.name, k));
    const res = (await pipe.exec()) ?? [];
    return res.map(([, h]: [unknown, unknown]) => fromHash(m, h as Record<string, string>)).filter(Boolean) as Row[];
  }

  async allPks(m: ModelMeta): Promise<string[]> {
    return this.redis.smembers(K.all(m.name));
  }

  async indexPks(m: ModelMeta, field: string, value: unknown): Promise<string[]> {
    return this.redis.smembers(K.ix(m.name, field, value));
  }

  async uniquePk(m: ModelMeta, fields: string[], values: unknown[]): Promise<string | null> {
    if (fields.length === m.pk.length && fields.every((f, i) => f === m.pk[i])) {
      const pk = values.map(String).join('|');
      return (await this.redis.exists(K.row(m.name, pk))) ? pk : null;
    }
    return this.redis.get(K.u(m.name, fields, values));
  }

  /** Keeps autoincrement ahead of loaded rows. */
  async bumpId(m: ModelMeta, atLeast: number) {
    const cur = Number((await this.redis.get(K.id(m.name))) ?? 0);
    if (atLeast > cur) await this.redis.set(K.id(m.name), String(atLeast));
  }

  async nextId(m: ModelMeta): Promise<number> {
    return this.redis.incr(K.id(m.name));
  }

  /** Deletes every ch:{agent-task}:* key (tests / reload from Postgres). */
  async flushAll() {
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.scan(cursor, 'MATCH', `${C.replace(/[{}]/g, '\\$&')}*`, 'COUNT', 1000);
      cursor = next;
      if (keys.length) await this.redis.del(...keys);
    } while (cursor !== '0');
  }

  async seq(): Promise<number> {
    return Number((await this.redis.hget(K.meta, 'seq')) ?? 0);
  }

  private async commit(checks: [string, string, string][], ops: (string | string[])[][], change: object | null): Promise<number> {
    try {
      return Number(await this.redis.eval(COMMIT_LUA, 2, K.meta, K.wal, JSON.stringify({ checks, ops, ...(change ? { wal: JSON.stringify([change]) } : {}) })));
    } catch (e: any) {
      const m = /P2002 (.*)/.exec(String(e?.message ?? ''));
      if (m) throw new StoreError('P2002', `Unique constraint failed on the fields: (${m[1]})`, { target: m[1].split(',') });
      throw e;
    }
  }

  /** Writes one row with its index/unique keys, seq+1 and the wal entry, atomically. `emit=false`: loader (no wal). */
  async writeRow(m: ModelMeta, row: Row, before: Row | null, emit = true) {
    const pk = pkOf(m, row);
    const checks: [string, string, string][] = [];
    const ops: (string | string[])[][] = [];
    if (before) {
      for (const f of m.indexed) if (before[f] != null && !sameValue(before[f], row[f])) ops.push(['srem', K.ix(m.name, f, before[f]), pk]);
      for (const u of m.uniques) {
        const old = u.map((f) => before[f]);
        if (old.every((v) => v != null) && u.some((f) => !sameValue(before[f], row[f]))) ops.push(['del', K.u(m.name, u, old)]);
      }
    }
    const hash = toHash(m, row);
    ops.push(['hset', K.row(m.name, pk), hash], ['sadd', K.all(m.name), pk]);
    for (const f of m.indexed) if (row[f] != null) ops.push(['sadd', K.ix(m.name, f, row[f]), pk]);
    for (const u of m.uniques) {
      const vals = u.map((f) => row[f]);
      if (vals.every((v) => v != null)) {
        checks.push([K.u(m.name, u, vals), pk, u.join(',')]);
        ops.push(['set', K.u(m.name, u, vals), pk]);
      }
    }
    await this.commit(checks, ops, emit ? { t: m.name, k: pk, op: 'u', v: Object.fromEntries(chunk(hash)) } : null);
  }

  async removeRow(m: ModelMeta, row: Row) {
    const pk = pkOf(m, row);
    const ops: (string | string[])[][] = [['del', K.row(m.name, pk)], ['srem', K.all(m.name), pk]];
    for (const f of m.indexed) if (row[f] != null) ops.push(['srem', K.ix(m.name, f, row[f]), pk]);
    for (const u of m.uniques) {
      const vals = u.map((f) => row[f]);
      if (vals.every((v) => v != null)) ops.push(['del', K.u(m.name, u, vals)]);
    }
    await this.commit([], ops, { t: m.name, k: pk, op: 'd' });
  }

  /** Loads what a relation field points at (to-one → row|null, to-many → rows). */
  rel = async (m: ModelMeta, row: Row, f: FieldMeta): Promise<Row | Row[] | null> => {
    const t = model(f.type);
    if (f.relationFromFields?.length) {
      const vals = f.relationFromFields.map((k) => row[k]);
      if (vals.some((v) => v == null)) return null;
      const pk = await this.uniquePk(t, f.relationToFields!, vals);
      return pk ? ((await this.loadMany(t, [pk]))[0] ?? null) : null;
    }
    const o = opposite(m, f); // the owning side holds the FK
    const from = o.relationFromFields!;
    const to = o.relationToFields!;
    const pks = from.length === 1 && t.indexed.includes(from[0]) ? await this.indexPks(t, from[0], row[to[0]]) : await this.allPks(t);
    const rows = (await this.loadMany(t, pks)).filter((r) => from.every((k, i) => sameValue(r[k], row[to[i]])));
    return f.isList ? rows : (rows[0] ?? null);
  };
}

export class ModelDelegate {
  constructor(
    private s: RedisStore,
    readonly m: ModelMeta,
  ) {}

  // ------------------------------------------------------------------ reads
  /** Candidate pks for a where: pk/unique/index lookup when the where pins one, else every row. */
  private async candidates(where: Args | undefined): Promise<string[]> {
    const w = where ?? {};
    for (const u of [this.m.pk, ...this.m.uniques]) {
      const compound = u.length > 1 ? w[u.join('_')] : undefined;
      const vals = compound ? u.map((f) => compound[f]) : u.map((f) => w[f]);
      if (vals.every((v) => v != null && typeof v !== 'object')) {
        const pk = await this.s.uniquePk(this.m, u, vals);
        return pk ? [pk] : [];
      }
    }
    for (const f of this.m.indexed) {
      const v = w[f];
      if (v != null && typeof v !== 'object') return this.s.indexPks(this.m, f, v);
      if (v && typeof v === 'object' && v.equals != null) return this.s.indexPks(this.m, f, v.equals);
    }
    return this.s.allPks(this.m);
  }

  /** where without compound-unique keys (`projectId_userId: {...}` → `projectId, userId`). */
  private flatWhere(where: Args | undefined): Args | undefined {
    if (!where) return where;
    const out: Args = {};
    for (const [k, v] of Object.entries(where)) {
      const u = [this.m.pk, ...this.m.uniques].find((x) => x.length > 1 && x.join('_') === k);
      if (u && v && typeof v === 'object') for (const f of u) out[f] = (v as Args)[f];
      else out[k] = v;
    }
    return out;
  }

  async rows(where?: Args): Promise<Row[]> {
    const w = this.flatWhere(where);
    const rows = await this.s.loadMany(this.m, await this.candidates(where));
    const out: Row[] = [];
    for (const r of rows) if (await matchWhere(this.m, r, w, this.s.rel)) out.push(r);
    return out;
  }

  async findMany(a: Args = {}) {
    let rows = sortRows(this.m, await this.rows(a.where), a.orderBy);
    if (a.distinct) {
      const seen = new Set<string>();
      const keys = Array.isArray(a.distinct) ? a.distinct : [a.distinct];
      rows = rows.filter((r) => {
        const k = JSON.stringify(keys.map((f: string) => r[f]));
        return seen.has(k) ? false : (seen.add(k), true);
      });
    }
    if (a.cursor) {
      const i = rows.findIndex((r) => Object.entries(this.flatWhere(a.cursor)!).every(([k, v]) => sameValue(r[k], v)));
      rows = i < 0 ? [] : rows.slice(i);
    }
    if (a.skip) rows = rows.slice(a.skip);
    if (a.take != null) rows = a.take < 0 ? rows.slice(a.take) : rows.slice(0, a.take);
    return Promise.all(rows.map((r) => this.shape(r, a)));
  }

  async findFirst(a: Args = {}) {
    return (await this.findMany({ ...a, take: 1 }))[0] ?? null;
  }
  async findUnique(a: Args) {
    return this.findFirst(a);
  }
  async findFirstOrThrow(a: Args = {}) {
    const r = await this.findFirst(a);
    if (!r) throw new StoreError('P2025', `No ${this.m.name} found`, { modelName: this.m.name });
    return r;
  }
  async findUniqueOrThrow(a: Args) {
    return this.findFirstOrThrow(a);
  }

  async count(a: Args = {}) {
    const rows = await this.rows(a.where);
    if (a.select && typeof a.select === 'object' && !a.select._all) {
      const out: Args = {};
      for (const k of Object.keys(a.select)) out[k] = rows.filter((r) => r[k] != null).length;
      return out;
    }
    return rows.length;
  }

  async aggregate(a: Args) {
    const rows = await this.rows(a.where);
    const out: Args = {};
    const pick = (spec: Args, fn: (vals: any[]) => any) => Object.fromEntries(Object.keys(spec).map((k) => [k, fn(rows.map((r) => r[k]).filter((v) => v != null))]));
    const num = (v: any) => (v instanceof Date ? v.getTime() : v);
    const cmp = (dir: 1 | -1) => (vals: any[]) => (vals.length ? vals.reduce((x, y) => (num(y) * dir > num(x) * dir ? y : x)) : null);
    if (a._max) out._max = pick(a._max, cmp(1));
    if (a._min) out._min = pick(a._min, cmp(-1));
    if (a._sum) out._sum = pick(a._sum, (v) => (v.length ? v.reduce((x, y) => x + y, 0) : null));
    if (a._avg) out._avg = pick(a._avg, (v) => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : null));
    if (a._count) out._count = a._count === true ? rows.length : pick(a._count, (v) => v.length);
    return out;
  }

  async groupBy(a: Args) {
    const rows = sortRows(this.m, await this.rows(a.where), a.orderBy);
    const by: string[] = Array.isArray(a.by) ? a.by : [a.by];
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify(by.map((f) => r[f]));
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    return [...groups.values()].map((g) => {
      const o: Args = Object.fromEntries(by.map((f) => [f, g[0][f]]));
      if (a._count) o._count = a._count === true ? g.length : Object.fromEntries(Object.keys(a._count).map((k) => [k, g.filter((r) => k === '_all' || r[k] != null).length]));
      if (a._max) o._max = Object.fromEntries(Object.keys(a._max).map((k) => [k, g.reduce((x: any, r) => (x == null || r[k] > x ? r[k] : x), null)]));
      return o;
    });
  }

  /** include / select projection, recursively. */
  async shape(row: Row, a: Args): Promise<Row> {
    const { include, select } = a;
    if (!include && !select) return { ...row };
    const out: Row = {};
    if (select) {
      for (const [k, v] of Object.entries(select)) {
        if (!v) continue;
        if (k === '_count') out._count = await this.counts(row, (v as Args).select ?? v);
        else if (this.m.byName.get(k)?.kind === 'object') out[k] = await this.relShape(row, k, v);
        else out[k] = row[k];
      }
      return out;
    }
    Object.assign(out, row);
    for (const [k, v] of Object.entries(include)) {
      if (!v) continue;
      if (k === '_count') out._count = await this.counts(row, (v as Args).select ?? v);
      else out[k] = await this.relShape(row, k, v);
    }
    return out;
  }

  private async relShape(row: Row, field: string, spec: true | Args) {
    const f = this.m.byName.get(field)!;
    const t = this.s.delegate(f.type);
    const sub = spec === true ? {} : (spec as Args);
    const got0 = await this.s.rel(this.m, row, f);
    if (Array.isArray(got0)) {
      let got: Row[] = got0;
      if (sub.where) {
        const kept = [];
        for (const r of got) if (await matchWhere(t.m, r, sub.where, this.s.rel)) kept.push(r);
        got = kept;
      }
      got = sortRows(t.m, got, sub.orderBy);
      if (sub.skip) got = got.slice(sub.skip);
      if (sub.take != null) got = got.slice(0, sub.take);
      return Promise.all(got.map((r) => t.shape(r, sub)));
    }
    return got0 ? t.shape(got0, sub) : null;
  }

  private async counts(row: Row, spec: Args) {
    const out: Args = {};
    for (const [k, v] of Object.entries(spec)) {
      if (!v) continue;
      const f = this.m.byName.get(k)!;
      let rows = (await this.s.rel(this.m, row, f)) as Row[];
      if (v && typeof v === 'object' && (v as Args).where) {
        const t = model(f.type);
        const kept = [];
        for (const r of rows) if (await matchWhere(t, r, (v as Args).where, this.s.rel)) kept.push(r);
        rows = kept;
      }
      out[k] = rows.length;
    }
    return out;
  }

  // ------------------------------------------------------------------ writes
  private async defaults(data: Args): Promise<Row> {
    const row: Row = {};
    const now = new Date();
    for (const f of this.m.fields) {
      if (f.kind === 'object') continue;
      let v = data[f.name];
      if (v === undefined) {
        const d = f.default;
        if (d && typeof d === 'object' && 'name' in d) {
          if (d.name === 'uuid' || d.name === 'cuid') v = randomUUID();
          else if (d.name === 'now') v = now;
          else if (d.name === 'autoincrement') v = await this.s.nextId(this.m);
        } else if (d !== undefined) v = d;
        else if (f.isUpdatedAt) v = now;
        else v = null;
      }
      row[f.name] = v instanceof Date || v === null ? v : f.type === 'DateTime' && v != null ? new Date(v) : v;
    }
    // like Prisma: a required column without a value or default is rejected before anything is written
    // (otherwise the row only fails later, in the Postgres persister)
    const missing = this.m.fields.filter((f) => f.kind !== 'object' && f.isRequired && row[f.name] == null).map((f) => f.name);
    if (missing.length) throw new Error(`Argument ${missing.join(', ')} is missing (${this.m.name}.create)`);
    return row;
  }

  /** Splits data into scalar values and nested relation writes; `relation: { connect }` sets the FK. */
  private split(data: Args): { scalars: Args; nested: [FieldMeta, Args][] } {
    const scalars: Args = {};
    const nested: [FieldMeta, Args][] = [];
    for (const [k, v] of Object.entries(data)) {
      const f = this.m.byName.get(k);
      if (f?.kind === 'object') {
        if (v === undefined) continue; // like Prisma: an undefined relation is left alone
        if (v?.connect && f.relationFromFields?.length) f.relationFromFields.forEach((ff, i) => (scalars[ff] = v.connect[f.relationToFields![i]]));
        else if (v?.disconnect && f.relationFromFields?.length) f.relationFromFields.forEach((ff) => (scalars[ff] = null));
        else nested.push([f, v]);
      } else scalars[k] = v;
    }
    return { scalars, nested };
  }

  private async assertFks(row: Row) {
    for (const f of this.m.fields) {
      if (f.kind !== 'object' || !f.relationFromFields?.length) continue;
      const vals = f.relationFromFields.map((k) => row[k]);
      if (vals.some((v) => v == null)) continue;
      if (!(await this.s.uniquePk(model(f.type), f.relationToFields!, vals)))
        throw new StoreError('P2003', `Foreign key constraint failed on the field: ${f.relationFromFields.join(',')}`, { field_name: f.relationFromFields.join(','), modelName: this.m.name });
    }
  }

  /** Nested writes on to-many relations: create, createMany, deleteMany, connect (FK set on the children). */
  private async nestedWrites(parent: Row, nested: [FieldMeta, Args][]) {
    for (const [f, ops] of nested) {
      const t = this.s.delegate(f.type);
      const o = opposite(this.m, f);
      const fk = Object.fromEntries(o.relationFromFields!.map((k, i) => [k, parent[o.relationToFields![i]]]));
      if (ops.deleteMany !== undefined) {
        const extra = ops.deleteMany === true || !Object.keys(ops.deleteMany ?? {}).length ? {} : ops.deleteMany;
        await t.deleteMany({ where: { ...extra, ...fk } });
      }
      const creates = [...(ops.create ? (Array.isArray(ops.create) ? ops.create : [ops.create]) : []), ...(ops.createMany?.data ?? [])];
      for (const c of creates) await t.create({ data: { ...c, ...fk } });
      if (ops.connect) for (const c of Array.isArray(ops.connect) ? ops.connect : [ops.connect]) await t.update({ where: c, data: fk });
      if (ops.upsert || ops.update || ops.updateMany || ops.set) throw new Error(`nested ${Object.keys(ops).join(',')} on ${this.m.name}.${f.name} not supported`);
    }
  }

  async create(a: Args) {
    const { scalars, nested } = this.split(a.data);
    const row = await this.defaults(scalars);
    const pk = pkOf(this.m, row);
    if (await this.s.uniquePk(this.m, this.m.pk, this.m.pk.map((k) => row[k]))) throw new StoreError('P2002', `Unique constraint failed on the fields: (${this.m.pk.join(',')})`, { target: this.m.pk, modelName: this.m.name });
    await this.assertFks(row);
    await this.s.writeRow(this.m, row, null);
    await this.nestedWrites(row, nested);
    void pk;
    return this.shape(row, a);
  }

  async createMany(a: Args) {
    let count = 0;
    for (const d of a.data) {
      try {
        await this.create({ data: d });
        count++;
      } catch (e) {
        if (!(a.skipDuplicates && e instanceof StoreError && e.code === 'P2002')) throw e;
      }
    }
    return { count };
  }

  private apply(row: Row, scalars: Args): Row {
    const next = { ...row };
    for (const [k, v] of Object.entries(scalars)) {
      if (v === undefined) continue;
      const f = this.m.byName.get(k);
      if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
        if ('set' in v) next[k] = v.set;
        else if ('increment' in v) next[k] = (next[k] ?? 0) + v.increment;
        else if ('decrement' in v) next[k] = (next[k] ?? 0) - v.decrement;
        else if ('multiply' in v) next[k] = (next[k] ?? 0) * v.multiply;
        else throw new Error(`update op ${Object.keys(v)} on ${this.m.name}.${k} not supported`);
      } else next[k] = f?.type === 'DateTime' && v != null ? new Date(v) : v;
    }
    for (const f of this.m.fields) if (f.isUpdatedAt) next[f.name] = new Date();
    return next;
  }

  private async updateRow(row: Row, data: Args): Promise<Row> {
    const { scalars, nested } = this.split(data);
    const next = this.apply(row, scalars);
    if (pkOf(this.m, next) !== pkOf(this.m, row)) throw new Error(`changing the primary key of ${this.m.name} is not supported`);
    await this.assertFks(next);
    await this.s.writeRow(this.m, next, row);
    await this.nestedWrites(next, nested);
    return next;
  }

  async update(a: Args) {
    const row = (await this.rows(a.where))[0];
    if (!row) throw new StoreError('P2025', `Record to update not found (${this.m.name})`, { modelName: this.m.name, cause: 'Record to update not found.' });
    return this.shape(await this.updateRow(row, a.data), a);
  }

  async updateMany(a: Args) {
    const rows = await this.rows(a.where);
    for (const r of rows) await this.updateRow(r, a.data);
    return { count: rows.length };
  }

  async upsert(a: Args) {
    const row = (await this.rows(a.where))[0];
    if (row) return this.shape(await this.updateRow(row, a.update), a);
    const flat = this.flatWhere(a.where)!;
    const keyFields = Object.fromEntries(Object.entries(flat).filter(([, v]) => v === null || typeof v !== 'object' || v instanceof Date));
    return this.create({ ...a, data: { ...keyFields, ...a.create } });
  }

  /** Deletes the row and applies onDelete rules of the relations that point at it (Cascade / SetNull). */
  private async deleteRow(row: Row) {
    for (const [, t] of models()) {
      for (const f of t.fields) {
        if (f.kind !== 'object' || f.type !== this.m.name || !f.relationFromFields?.length) continue;
        const where = Object.fromEntries(f.relationFromFields.map((k, i) => [k, row[f.relationToFields![i]]]));
        const d = this.s.delegate(t.name);
        if (f.relationOnDelete === 'Cascade') await d.deleteMany({ where });
        else if (f.relationOnDelete === 'SetNull' || (!f.relationOnDelete && !f.isRequired)) await d.updateMany({ where, data: Object.fromEntries(f.relationFromFields.map((k) => [k, null])) });
        else if (((await d.count({ where })) as number) > 0)
          throw new StoreError('P2003', `Foreign key constraint failed: ${t.name}.${f.name} still points at ${this.m.name}`, { modelName: this.m.name });
      }
    }
    await this.s.removeRow(this.m, row);
  }

  async delete(a: Args) {
    const row = (await this.rows(a.where))[0];
    if (!row) throw new StoreError('P2025', `Record to delete does not exist (${this.m.name})`, { modelName: this.m.name, cause: 'Record to delete does not exist.' });
    const shaped = await this.shape(row, a);
    await this.deleteRow(row);
    return shaped;
  }

  async deleteMany(a: Args = {}) {
    const rows = await this.rows(a.where);
    for (const r of rows) await this.deleteRow(r);
    return { count: rows.length };
  }
}

const chunk = (a: string[]) => {
  const out: [string, string][] = [];
  for (let i = 0; i < a.length; i += 2) out.push([a[i], a[i + 1]]);
  return out;
};
