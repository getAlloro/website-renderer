import Redis from 'ioredis';

export const REDIS_COMMAND_TIMEOUT_MS = 2000;
export const REDIS_MAX_RETRIES_PER_REQUEST = 2;

let redis: Redis | null = null;

export function getRedis(): Redis {
  if (!redis) {
    redis = new Redis({
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: parseInt(process.env.REDIS_PORT || '6379', 10),
      // A slow or unreachable Redis must never hold a page: each command gives up
      // after 2 s and the caller renders uncached (plans/12182026-no-ticket-render-hang-nocache-plan.md).
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
      maxRetriesPerRequest: REDIS_MAX_RETRIES_PER_REQUEST,
      lazyConnect: true,
      ...(process.env.REDIS_TLS === 'true' && { tls: {} }),
    });

    redis.on('error', (err) => {
      console.error('[Redis] Connection error:', err.message);
    });

    redis.connect().catch((err) => {
      console.error('[Redis] Failed to connect:', err.message);
    });
  }

  return redis;
}

export async function closeRedis(): Promise<void> {
  if (redis) {
    await redis.quit();
    redis = null;
  }
}
