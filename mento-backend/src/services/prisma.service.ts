import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { RedisStore } from '../store/redis-store';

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
 * STORE=redis: the service reads and writes only Redis (docs/SERVER_PLAN.md); mento-sync mirrors it to Postgres.
 * Injected under the PrismaService token, so controllers keep calling this.prisma.<model>.<op>().
 */
export const prismaProvider = {
  provide: PrismaService,
  useFactory: (): PrismaService => {
    if (process.env.STORE !== 'redis') return new PrismaService();
    const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
    new Logger('Store').log(`RedisStore on ${url.replace(/\/\/[^@]*@/, '//***@')}`);
    return new RedisStore(new Redis(url, { maxRetriesPerRequest: 3 })) as unknown as PrismaService;
  },
};
