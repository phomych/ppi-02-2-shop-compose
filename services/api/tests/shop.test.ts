// Працює з окремою базою shop_test, див. сервіс test у docker-compose.dev.yml
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/app.ts';
import { pool } from '../src/db.ts';
import { processNextOrder } from '../src/process-order.ts';
import { redis } from '../src/redis.ts';

if (process.env.POSTGRES_DB !== 'shop_test') {
  throw new Error('Тести змінюють залишки товарів, тому працюють лише з базою shop_test');
}

const server = createApp('test').listen(0);
let baseUrl: string;

before(async () => {
  await redis.connect();
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await redis.close();
  await pool.end();
});

/** Клієнт із власною сесією, як окремий браузер. */
function createClient(cookie = '') {
  return async (method: string, path: string, body?: unknown) => {
    const response = await fetch(baseUrl + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const setCookie = response.headers.get('set-cookie') ?? '';
    cookie = setCookie.split(';')[0] || cookie;
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined, setCookie };
  };
}

async function setStock(productId: number, stock: number) {
  await pool.query('UPDATE products SET stock = $1 WHERE id = $2', [stock, productId]);
}
async function getStock(productId: number): Promise<number> {
  const { rows } = await pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
  return rows[0].stock;
}

/** Замовляє товари в новій сесії, повертає клієнта й відповідь. */
async function placeOrder(items: Record<number, number>) {
  const client = createClient();
  for (const [id, quantity] of Object.entries(items)) {
    await client('PUT', `/cart/items/${id}`, { quantity });
  }
  return { client, order: await client('POST', '/orders') };
}

describe('кошик', () => {
  it('рахує суму, змінює кількість і видаляє товар', async () => {
    const client = createClient();
    assert.deepEqual((await client('GET', '/cart')).body, { items: [], totalKopecks: 0 });

    await client('PUT', '/cart/items/1', { quantity: 2 });
    const { body } = await client('PUT', '/cart/items/2', { quantity: 3 });
    assert.equal(body.totalKopecks, 2 * 249_900 + 3 * 79_900);

    await client('PUT', '/cart/items/1', { quantity: 1 });
    assert.equal((await client('DELETE', '/cart/items/2')).status, 204);
    assert.equal((await client('GET', '/cart')).body.totalKopecks, 249_900);
    assert.equal((await client('DELETE', '/cart/items/2')).status, 404);
  });

  it('у кожної сесії свій кошик', async () => {
    const first = createClient();
    await first('PUT', '/cart/items/1', { quantity: 1 });
    assert.deepEqual((await createClient()('GET', '/cart')).body.items, []);
  });

  it('невідомий sid замінюється новим', async () => {
    const forged = 'sid=00000000-0000-4000-8000-000000000000';
    const { setCookie } = await createClient(forged)('GET', '/cart');
    assert.match(setCookie, /^sid=[0-9a-f-]{36};.*HttpOnly.*SameSite=Lax/);
    assert.ok(!setCookie.startsWith(forged));
  });

  for (const quantity of [0, -1, 1.5, '2', 100, undefined]) {
    it(`400: кількість ${JSON.stringify(quantity)}`, async () => {
      assert.equal((await createClient()('PUT', '/cart/items/1', { quantity })).status, 400);
    });
  }

  it('404 для невідомого товару, 400 для неправильного id', async () => {
    const client = createClient();
    assert.equal((await client('PUT', '/cart/items/9999', { quantity: 1 })).status, 404);
    assert.equal((await client('PUT', '/cart/items/abc', { quantity: 1 })).status, 400);
  });
});

describe('замовлення', () => {
  beforeEach(async () => {
    while (await processNextOrder());
    await setStock(1, 10);
    await setStock(3, 3);
  });

  it('створюється з кошика й очищає його', async () => {
    const { client, order } = await placeOrder({ 1: 2 });
    assert.equal(order.status, 201);
    assert.equal(order.body.status, 'pending');
    assert.equal(order.body.totalKopecks, 499_800);
    assert.deepEqual((await client('GET', '/cart')).body.items, []);
    assert.equal((await client('POST', '/orders')).status, 400);
  });

  it('два одночасні запити не створюють два замовлення', async () => {
    const client = createClient();
    await client('PUT', '/cart/items/1', { quantity: 1 });
    const results = await Promise.all([client('POST', '/orders'), client('POST', '/orders')]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 400]);
  });

  it('інша сесія не бачить чужого замовлення', async () => {
    const { client, order } = await placeOrder({ 1: 1 });
    assert.equal((await client('GET', `/orders/${order.body.id}`)).status, 200);
    assert.equal((await createClient()('GET', `/orders/${order.body.id}`)).status, 404);
  });

  it('обробник підтверджує замовлення і зменшує залишок', async () => {
    const { client, order } = await placeOrder({ 1: 2, 3: 1 });
    await processNextOrder();
    assert.equal((await client('GET', `/orders/${order.body.id}`)).body.status, 'confirmed');
    assert.deepEqual([await getStock(1), await getStock(3)], [8, 2]);
  });

  it('якщо одного товару бракує, відхиляє все замовлення без зміни залишків', async () => {
    const { client, order } = await placeOrder({ 1: 1, 3: 4 });
    await processNextOrder();
    assert.equal((await client('GET', `/orders/${order.body.id}`)).body.status, 'rejected');
    assert.deepEqual([await getStock(1), await getStock(3)], [10, 3]);
  });

  it('кілька обробників одночасно не продають більше, ніж є', async () => {
    const orders = await Promise.all(Array.from({ length: 8 }, () => placeOrder({ 3: 1 })));
    const worker = async () => {
      while (await processNextOrder());
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    const statuses = await Promise.all(
      orders.map(async ({ client, order }) => (await client('GET', `/orders/${order.body.id}`)).body.status),
    );
    assert.equal(statuses.filter((status) => status === 'confirmed').length, 3);
    assert.equal(statuses.filter((status) => status === 'rejected').length, 5);
    assert.equal(await getStock(3), 0);
  });
});
