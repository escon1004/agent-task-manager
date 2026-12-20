// Compares Redis (live data) with Postgres (durable copy): seq vs cursor and row counts per model.
//   REDIS_URL=... PG_DATABASE_URL=... npx tsx scripts/sync-check.ts [--flush]   (--flush applies the pending wal first)
import Redis from 'ioredis';
import { RedisStore } from '../src/store/redis-store';
import { StoreSync } from '../src/sync/sync';
import { models } from '../src/store/meta';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaClient: Pg } = require('.prisma/pg-client');

(async () => {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
  const store: any = new RedisStore(redis);
  const pg = new Pg();
  const sync = new StoreSync(store, pg);
  console.log(`redis seq ${await store.seq()}, pg cursor ${await sync.pgCursor()}`);
  if (process.argv.includes('--flush')) {
    let n = 0;
    while ((await sync.step(0)) > 0) n++;
    console.log(`flushed ${n} batch(es): redis seq ${await store.seq()}, pg cursor ${await sync.pgCursor()}`);
    await sync.stop(0);
  }
  let diff = 0;
  let total = 0;
  for (const [name, m] of models()) {
    const a = (await store.allPks(m)).length;
    const b = await pg[name[0].toLowerCase() + name.slice(1)].count();
    total += a;
    if (a !== b) {
      diff++;
      console.log(`DIFF ${name}: redis ${a}, postgres ${b}`);
    }
  }
  console.log(`${total} rows in redis, ${diff} model(s) differ`);
  redis.disconnect();
  await pg.$disconnect();
  process.exit(diff ? 1 : 0);
})();
