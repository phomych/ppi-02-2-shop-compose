import { resolvePtr } from 'node:dns/promises';
import { hostname, networkInterfaces } from 'node:os';
import { createApp } from './app.ts';
import { pool, requireEnv } from './db.ts';
import { redis } from './redis.ts';

// hostname() у Docker дає лише ID контейнера, а назву знає вбудований DNS (PTR-запис)
async function containerName(): Promise<string> {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((item) => item && item.family === 'IPv4' && !item.internal)?.address;
  if (!address) return hostname();
  try {
    const [name] = await resolvePtr(`${address.split('.').reverse().join('.')}.in-addr.arpa`);
    return name?.split('.')[0] || hostname();
  } catch {
    return hostname();
  }
}

const port = Number(requireEnv('PORT'));
await redis.connect();
const instanceName = await containerName();

const server = createApp(instanceName).listen(port, (error) => {
  if (error) throw error;
  console.log(`${instanceName}: API слухає порт ${port}`);
});

function shutdown(): void {
  // Запобіжник: Docker за замовчуванням чекає 10 секунд
  setTimeout(() => process.exit(1), 8000).unref();
  server.close(async () => {
    await Promise.allSettled([redis.close(), pool.end()]);
    process.exit(0);
  });
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
