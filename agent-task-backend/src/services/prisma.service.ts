import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { loadIntoRedis } from '../store/load';
import { K, RedisStore } from '../store/redis-store';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Prisma');

  async onModuleInit() {
    await this.$connect();
    if ((process.env.DATABASE_URL ?? '').startsWith('file:')) {
      // SQLite: WAL so reads are not blocked by writes; wait instead of failing on a busy lock
      await this.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await this.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
      await this.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
      this.log.log('SQLite WAL mode on');
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

/**
 * STORE=redis: the service reads and writes only Redis (docs/SERVER_PLAN.md). With PG_DATABASE_URL set, StoreSync
 * first fills Redis from the newer side (Redis / Postgres / first start: the SQLite file at DATABASE_URL) and then
 * mirrors the Redis wal to Postgres in the background (write-behind, same process).
 * Injected under the PrismaService token, so controllers keep calling this.prisma.<model>.<op>().
 */
export const prismaProvider = {
  provide: PrismaService,
  useFactory: async (): Promise<PrismaService> => {
    if (process.env.STORE !== 'redis') return new PrismaService();
    const log = new Logger('Store');
    const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
    log.log(`RedisStore on ${url.replace(/\/\/[^@]*@/, '//***@')}`);
    const store = new RedisStore(new Redis(url, { maxRetriesPerRequest: 3 }));
    if (process.env.PG_DATABASE_URL) {
      const { StoreSync } = await import('../sync/sync');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PrismaClient: PgClient } = require('.prisma/pg-client');
      const sync = new StoreSync(store, new PgClient(), (s) => new Logger('Sync').log(s));
      const sqlite = (process.env.DATABASE_URL ?? '').startsWith('file:') ? new PrismaClient() : undefined;
      log.log(`startup load: ${await sync.load(sqlite)}`);
      await sqlite?.$disconnect();
      void sync.run();
      for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => void sync.stop().finally(() => process.exit(0)));
      (store as any).sync = sync;
    } else {
      log.warn('PG_DATABASE_URL not set: Redis only, nothing is persisted to Postgres');
      // first start without Postgres: take the SQLite file so the service does not come up empty
      if (!(await store.redis.hexists(K.meta, 'loaded_at')) && (process.env.DATABASE_URL ?? '').startsWith('file:')) {
        const sqlite = new PrismaClient();
        log.log(`startup load: ${await loadIntoRedis(store, sqlite, { flush: true, seq: 0 })} rows from SQLite`);
        await sqlite.$disconnect();
      }
    }
    return store as unknown as PrismaService;
  },
};
