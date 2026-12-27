import { createClient } from 'redis';
import { requireEnv } from './db.ts';

export const SESSION_TTL_SECONDS = 24 * 60 * 60;

export const sessionKey = (sid: string): string => `session:${sid}`;
export const cartKey = (sid: string): string => `cart:${sid}`;

export const redis = createClient({
  socket: {
    host: requireEnv('REDIS_HOST'),
    port: Number(requireEnv('REDIS_PORT')),
  },
  password: requireEnv('REDIS_PASSWORD'),
  // Коли Redis недоступний, запит одразу отримує помилку, а не чекає в черзі
  disableOfflineQueue: true,
});

redis.on('error', (error: Error) => console.error('Помилка Redis:', error.message));
