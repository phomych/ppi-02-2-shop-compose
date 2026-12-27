import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pool } from './db.ts';
import { processNextOrder } from './process-order.ts';

const IDLE_DELAY_MS = 1000;

const stop = new AbortController();
process.once('SIGTERM', () => stop.abort());
process.once('SIGINT', () => stop.abort());

while (!stop.signal.aborted) {
  let processed = false;
  try {
    processed = await processNextOrder();
  } catch (error) {
    console.error('Помилка обробки замовлення:', error);
  }
  await writeFile('/tmp/heartbeat', new Date().toISOString());
  if (!processed) {
    // Помилка тут означає лише перерване очікування під час зупинки
    await sleep(IDLE_DELAY_MS, undefined, { signal: stop.signal }).catch(() => {});
  }
}

await pool.end();
