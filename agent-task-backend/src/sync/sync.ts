import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { fromHash, model, models, type ModelMeta, type Row } from '../store/meta';
import { loadIntoRedis } from '../store/load';
import { C, K, type RedisStore } from '../store/redis-store';

/**
 * Redis ↔ Postgres for Agent Task Manager (docs/SERVER_PLAN.md step 3). The service only talks to Redis; this module
 *  - load():   at startup, picks the newer side (Redis meta.seq vs PG PersistCursor.seq) and fills Redis if needed;
 *  - persist(): write-behind, applies the Redis wal (ch:{agent-task}:wal) to Postgres in seq order.
 * Rules (from the BASO data-layer design, kept because they are what makes it safe):
 *  - single consumer: a Redis lease, so only one process persists;
 *  - batches of up to BATCH entries, last value per (model, pk), whole-row upserts, deletes by pk;
 *  - the cursor is written in the same PG transaction as the rows, so a batch is applied exactly once in effect
 *    (re-applying is harmless: rows are absolute values);
 *  - parents are upserted before children and children deleted before parents (FK order from the schema).
 */
const STREAM = 'agent-task';
const BATCH = 500;
const LEASE = `${C}lease:persist`;
const LEASE_MS = 15_000;

type PgClient = any; // generated from prisma/postgres/schema.prisma into node_modules/.prisma/pg-client
type Change = { t: string; k: string; op: 'u' | 'd'; v?: Record<string, string> };

/** Model names, parents before children (no cycles or self relations in the Agent Task Manager schema; checked at startup). */
export function fkOrder(): string[] {
  const out: string[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (n: string) => {
    if (done.has(n)) return;
    if (visiting.has(n)) throw new Error(`relation cycle at ${n}: sync needs an explicit order`);
    visiting.add(n);
    for (const f of model(n).fields) if (f.kind === 'object' && f.relationFromFields?.length && f.type !== n) visit(f.type);
    visiting.delete(n);
    done.add(n);
    out.push(n);
  };
  for (const n of models().keys()) visit(n);
  return out;
}

const delegateOf = (client: any, m: ModelMeta) => client[m.name[0].toLowerCase() + m.name.slice(1)];
const q = (id: string) => `"${id.replace(/"/g, '""')}"`;
/** INSERT ... ON CONFLICT (pk) DO UPDATE with every scalar column (whole row, absolute values: idempotent). */
async function upsertRow(tx: any, m: ModelMeta, row: Row) {
  const cols = m.fields.filter((f) => f.kind !== 'object').map((f) => f.name);
  const set = cols.filter((c) => !m.pk.includes(c)).map((c) => `${q(c)} = EXCLUDED.${q(c)}`);
  const sql =
    `INSERT INTO ${q(m.name)} (${cols.map(q).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ` +
    `ON CONFLICT (${m.pk.map(q).join(', ')}) DO ${set.length ? `UPDATE SET ${set.join(', ')}` : 'NOTHING'}`;
  await tx.$executeRawUnsafe(sql, ...cols.map((c) => row[c] ?? null));
}
const pkFromKey = (m: ModelMeta, k: string): Row => {
  const parts = k.split('|');
  return Object.fromEntries(m.pk.map((f, i) => [f, m.byName.get(f)!.type === 'Int' ? Number(parts[i]) : parts[i]]));
};

export class StoreSync {
  private order = fkOrder();
  private lastId = '0-0';
  private stopped = false;
  private token = randomUUID();
  lastError: string | null = null;
  private blocking: Redis | null = null;

  constructor(
    private store: RedisStore,
    private pg: PgClient,
    private log: (s: string) => void = () => {},
  ) {}

  private get redis() {
    return this.store.redis;
  }

  async pgCursor(): Promise<number | null> {
    const c = await this.pg.persistCursor.findUnique({ where: { stream: STREAM } });
    return c ? c.seq : null;
  }

  /**
   * Startup. `fallback` (the SQLite client) is the first-run source when both Redis and Postgres are empty,
   * so an existing SQLite install moves over on its first Redis/PG start.
   */
  async load(fallback?: PrismaClient): Promise<'redis' | 'postgres' | 'sqlite' | 'empty'> {
    const loaded = await this.redis.hexists(K.meta, 'loaded_at');
    const rSeq = await this.store.seq();
    const cursor = await this.pgCursor();
    if (loaded && (cursor == null || rSeq >= cursor)) {
      // Redis is current (or ahead: the persister catches up). A new, empty Postgres gets a full copy first.
      if (cursor == null) await this.snapshotToPg();
      this.log(`load: Redis seq ${rSeq} (PG cursor ${cursor ?? 'none'})`);
      return 'redis';
    }
    if (cursor != null) {
      // Redis empty or behind (lost AOF): Postgres is the truth.
      const n = await loadIntoRedis(this.store, this.pg, { flush: true, seq: cursor });
      this.log(`load: ${n} rows from Postgres, seq ${cursor}`);
      return 'postgres';
    }
    if (fallback) {
      const n = await loadIntoRedis(this.store, fallback, { flush: true, seq: 0 });
      await this.snapshotToPg();
      this.log(`load: ${n} rows from SQLite (first start), copied to Postgres`);
      return 'sqlite';
    }
    return 'empty';
  }

  /** Copies every Redis row into Postgres and sets the cursor to the Redis seq taken before the copy. */
  async snapshotToPg() {
    const seq = await this.store.seq();
    const ms = this.order.map(model);
    const rows = new Map<string, Row[]>();
    for (const m of ms) rows.set(m.name, await this.store.loadMany(m, await this.store.allPks(m)));
    await this.pg.$transaction(
      async (tx: any) => {
        for (const m of [...ms].reverse()) await delegateOf(tx, m).deleteMany({});
        for (const m of ms) {
          const list = rows.get(m.name)!;
          for (let i = 0; i < list.length; i += 500) await delegateOf(tx, m).createMany({ data: list.slice(i, i + 500) });
        }
        await tx.persistCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, seq }, update: { seq } });
      },
      { timeout: 120_000 },
    );
    this.log(`snapshot: ${[...rows.values()].reduce((a, l) => a + l.length, 0)} rows to Postgres, cursor ${seq}`);
  }

  /** One lease check + one batch. Returns how many wal entries were applied. */
  async step(blockMs = 1000): Promise<number> {
    if (!(await this.holdLease())) return 0;
    const cursor = (await this.pgCursor()) ?? 0;
    const entries = await this.read(cursor, blockMs);
    if (!entries.length) return 0;
    const last = new Map<string, Change>(); // (model|pk) → last change
    for (const e of entries) for (const c of e.changes) last.set(`${c.t}\u0000${c.k}`, c);
    const byModel = new Map<string, Change[]>();
    for (const c of last.values()) (byModel.get(c.t) ?? byModel.set(c.t, []).get(c.t)!).push(c);
    const seq = entries[entries.length - 1].seq;
    await this.pg.$transaction(
      async (tx: any) => {
        for (const name of [...this.order].reverse()) {
          const m = model(name);
          for (const c of byModel.get(name) ?? []) if (c.op === 'd') await delegateOf(tx, m).deleteMany({ where: pkFromKey(m, c.k) });
        }
        for (const name of this.order) {
          const m = model(name);
          for (const c of byModel.get(name) ?? []) {
            if (c.op !== 'u') continue;
            await upsertRow(tx, m, fromHash(m, c.v ?? {})!);
          }
        }
        await tx.persistCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, seq }, update: { seq } });
      },
      { timeout: 60_000 },
    );
    // keep the wal short: everything up to the applied entry is in Postgres now
    await this.redis.xtrim(K.wal, 'MINID', entries[entries.length - 1].id);
    return entries.length;
  }

  /** Reads wal entries with seq > cursor, in order (stream ids follow seq: both come from the same Lua commit). */
  private async read(cursor: number, blockMs: number) {
    const out: { id: string; seq: number; changes: Change[] }[] = [];
    const take = (res: [string, string[]][]) => {
      for (const [id, fields] of res) {
        this.lastId = id;
        const f: Record<string, string> = {};
        for (let i = 0; i < fields.length; i += 2) f[fields[i]] = fields[i + 1];
        const seq = Number(f.seq);
        if (seq > cursor) out.push({ id, seq, changes: JSON.parse(f.ch) });
      }
    };
    // after a restart lastId is 0-0: scan from the start (entries <= cursor are skipped)
    take(await this.redis.xrange(K.wal, `(${this.lastId}`, '+', 'COUNT', BATCH));
    if (!out.length && blockMs > 0) {
      // a blocking read holds its connection: it must not be the one the service uses for its own commands
      this.blocking ??= this.redis.duplicate();
      const res = await this.blocking.xread('COUNT', BATCH, 'BLOCK', blockMs, 'STREAMS', K.wal, this.lastId);
      if (res) take(res[0][1] as [string, string[]][]);
    }
    if (out.length) {
      const gap = out[0].seq !== cursor + 1;
      if (gap) throw new Error(`wal gap: PG cursor ${cursor}, next wal seq ${out[0].seq} (Redis lost entries; restart to reload from Postgres)`);
    }
    return out;
  }

  private async holdLease(): Promise<boolean> {
    const ok = await this.redis.set(LEASE, this.token, 'PX', LEASE_MS, 'NX');
    if (ok) return true;
    if ((await this.redis.get(LEASE)) !== this.token) return false;
    await this.redis.pexpire(LEASE, LEASE_MS);
    return true;
  }

  /** Runs until stop(); errors are logged and retried with backoff. */
  async run() {
    let wait = 500;
    let lastLag = 0;
    while (!this.stopped) {
      try {
        await this.step();
        this.lastError = null;
        wait = 500;
        if (Date.now() - lastLag > 30_000) {
          lastLag = Date.now();
          const lag = (await this.store.seq()) - ((await this.pgCursor()) ?? 0);
          if (lag > 0) this.log(`lag ${lag}`);
        }
      } catch (e: any) {
        this.lastError = String(e?.message ?? e);
        this.log(`error: ${this.lastError}`);
        await new Promise((r) => setTimeout(r, wait));
        wait = Math.min(wait * 2, 30_000);
      }
    }
  }

  /** Stops the loop after a final flush of what is already in the wal. */
  async stop(timeoutMs = 10_000) {
    this.stopped = true;
    const until = Date.now() + timeoutMs;
    while (Date.now() < until && (await this.step(0)) > 0);
    if ((await this.redis.get(LEASE)) === this.token) await this.redis.del(LEASE);
    this.blocking?.disconnect();
  }
}
