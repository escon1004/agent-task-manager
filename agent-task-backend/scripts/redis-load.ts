// Loads the database at DATABASE_URL (SQLite by default) into Redis at REDIS_URL, replacing agent-task:* keys.
//   REDIS_URL=redis://localhost:16379 npx tsx scripts/redis-load.ts
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { loadIntoRedis } from '../src/store/load';
import { RedisStore } from '../src/store/redis-store';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const db = new PrismaClient();
loadIntoRedis(new RedisStore(redis), db, { flush: true, log: (s) => console.log(`[redis-load] ${s}`) })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
    redis.disconnect();
  });
