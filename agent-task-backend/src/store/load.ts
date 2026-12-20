import { PrismaClient } from '@prisma/client';
import { models, type Row } from './meta';
import { K, type RedisStore } from './redis-store';

/**
 * Copies every row of every model from a Prisma database (SQLite locally, Postgres via agent-task-sync) into Redis.
 * Rows go in without change events (they are already in the database). Sets meta seq/loaded_at when done.
 * `source` must be a client for a schema with the same models (prisma/schema.prisma or prisma/postgres/schema.prisma).
 */
export async function loadIntoRedis(store: RedisStore, source: PrismaClient, opts: { flush?: boolean; seq?: number; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  if (opts.flush) await store.flushAll();
  let total = 0;
  for (const [name, m] of models()) {
    const delegate = (source as any)[name[0].toLowerCase() + name.slice(1)];
    const rows: Row[] = await delegate.findMany();
    for (const r of rows) await store.writeRow(m, r, null, false);
    const auto = m.fields.find((f) => f.isId && typeof f.default === 'object' && (f.default as any)?.name === 'autoincrement');
    if (auto && rows.length) await store.bumpId(m, Math.max(...rows.map((r) => Number(r[auto.name]))));
    total += rows.length;
    if (rows.length) log(`${name}: ${rows.length}`);
  }
  // seq continues from the database's persist cursor (Postgres) so later wal entries line up with it
  await store.redis.hset(K.meta, 'seq', String(opts.seq ?? 0), 'loaded_seq', String(opts.seq ?? 0), 'loaded_at', new Date().toISOString());
  log(`loaded ${total} rows`);
  return total;
}
