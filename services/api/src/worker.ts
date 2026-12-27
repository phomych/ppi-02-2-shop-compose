import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pool, withTransaction } from './db.ts';

const IDLE_DELAY_MS = 1000;

async function processNextOrder(): Promise<boolean> {
  return withTransaction(async (client) => {
    // SKIP LOCKED: інший worker пропустить уже взяте замовлення
    const orders = await client.query<{ id: number }>(
      `SELECT id FROM orders WHERE status = 'pending'
        ORDER BY id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED`,
    );
    const order = orders.rows[0];
    if (!order) return false;

    // Блокуємо товари в порядку id, щоб уникнути взаємних блокувань
    const items = await client.query<{ quantity: number; stock: number }>(
      `SELECT i.quantity, p.stock
         FROM order_items i JOIN products p ON p.id = i.product_id
        WHERE i.order_id = $1
        ORDER BY p.id
          FOR NO KEY UPDATE OF p`,
      [order.id],
    );
    const enough = items.rows.every((item) => item.stock >= item.quantity);

    if (enough) {
      await client.query(
        `UPDATE products p SET stock = p.stock - i.quantity
           FROM order_items i
          WHERE i.order_id = $1 AND p.id = i.product_id`,
        [order.id],
      );
    }
    const status = enough ? 'confirmed' : 'rejected';
    await client.query('UPDATE orders SET status = $1 WHERE id = $2', [status, order.id]);
    console.log(`Замовлення ${order.id}: ${status}`);
    return true;
  });
}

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
