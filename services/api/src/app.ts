import { randomUUID } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { pool, withTransaction } from './db.ts';
import { SESSION_TTL_SECONDS, cartKey, redis, sessionKey } from './redis.ts';

const MAX_QUANTITY = 99;
const MAX_INT = 2_147_483_647;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function parseId(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > MAX_INT) {
    throw new HttpError(400, 'Некоректний ідентифікатор');
  }
  return Number(value);
}

function parseQuantity(body: unknown): number {
  const quantity =
    typeof body === 'object' && body !== null && 'quantity' in body ? body.quantity : undefined;
  if (
    typeof quantity !== 'number' ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_QUANTITY
  ) {
    throw new HttpError(400, `Кількість має бути цілим числом від 1 до ${MAX_QUANTITY}`);
  }
  return quantity;
}

function readSid(header: string | undefined): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const [name, value] = part.trim().split('=');
    if (name === 'sid' && value && UUID_PATTERN.test(value)) return value;
  }
  return undefined;
}

async function session(req: Request, res: Response, next: NextFunction): Promise<void> {
  let sid = readSid(req.headers.cookie);

  // EXPIRE повертає 0, якщо сесії немає: чужий або прострочений sid не приймаємо
  if (sid && (await redis.expire(sessionKey(sid), SESSION_TTL_SECONDS))) {
    await redis.expire(cartKey(sid), SESSION_TTL_SECONDS);
  } else {
    sid = randomUUID();
    const data = JSON.stringify({ createdAt: new Date().toISOString() });
    await redis.setEx(sessionKey(sid), SESSION_TTL_SECONDS, data);
  }

  res.cookie('sid', sid, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: SESSION_TTL_SECONDS * 1000,
  });
  res.locals.sid = sid;
  next();
}

async function readCart(sid: string) {
  const cart = await redis.hGetAll(cartKey(sid));
  const { rows } = await pool.query<{ id: number; name: string; priceKopecks: number }>(
    `SELECT id, name, price_kopecks AS "priceKopecks"
       FROM products WHERE id = ANY($1::int[]) ORDER BY id`,
    [Object.keys(cart).map(Number)],
  );
  const items = rows.map(({ id, name, priceKopecks }) => {
    const quantity = Number(cart[String(id)]);
    return { productId: id, name, priceKopecks, quantity, sumKopecks: priceKopecks * quantity };
  });
  return { items, totalKopecks: items.reduce((sum, item) => sum + item.sumKopecks, 0) };
}

async function insertOrder(sid: string, cart: Record<string, string>) {
  const productIds = Object.keys(cart).map(Number);
  const quantities = Object.values(cart).map(Number);

  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: number; price_kopecks: number }>(
      'SELECT id, price_kopecks FROM products WHERE id = ANY($1::int[])',
      [productIds],
    );
    const priceById = new Map(rows.map((row) => [row.id, row.price_kopecks]));
    const prices = productIds.map((id) => {
      const price = priceById.get(id);
      if (price === undefined) throw new HttpError(400, `Товару ${id} з кошика більше немає`);
      return price;
    });
    const total = prices.reduce((sum, price, i) => sum + price * quantities[i]!, 0);

    const order = await client.query<{ id: number; status: string }>(
      'INSERT INTO orders (session_id, total_kopecks) VALUES ($1, $2) RETURNING id, status',
      [sid, total],
    );
    const { id, status } = order.rows[0]!;

    await client.query(
      `INSERT INTO order_items (order_id, product_id, quantity, price_kopecks)
       SELECT $1::int, item.*
         FROM unnest($2::int[], $3::int[], $4::int[]) AS item`,
      [id, productIds, quantities, prices],
    );
    return { id, status, totalKopecks: total };
  });
}

async function createOrder(sid: string) {
  const key = cartKey(sid);
  // Читаємо й очищаємо кошик атомарно, щоб подвійний запит не створив два замовлення
  const [cart] = (await redis.multi().hGetAll(key).del(key).exec()) as unknown as [
    Record<string, string>,
    number,
  ];
  if (Object.keys(cart).length === 0) throw new HttpError(400, 'Кошик порожній');

  try {
    return await insertOrder(sid, cart);
  } catch (error) {
    // Повертаємо кошик, не затираючи те, що користувач устиг додати
    const restore = redis.multi();
    for (const [productId, quantity] of Object.entries(cart)) {
      restore.hSetNX(key, productId, quantity);
    }
    restore.expire(key, SESSION_TTL_SECONDS);
    await restore.exec().catch((restoreError: unknown) => {
      console.error('Не вдалося відновити кошик:', restoreError);
    });
    throw error;
  }
}

export function createApp(instanceName: string) {
  const app = express();
  app.disable('x-powered-by');
  // Перед api один проксі (nginx): req.secure береться з X-Forwarded-Proto
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.set('X-Instance', instanceName);
    next();
  });
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/products', async (_req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, price_kopecks AS "priceKopecks", stock FROM products ORDER BY id',
    );
    res.json(rows);
  });

  app.use(['/cart', '/orders'], session);

  app.get('/cart', async (_req, res) => {
    res.json(await readCart(res.locals.sid as string));
  });

  app.put('/cart/items/:productId', async (req, res) => {
    const sid = res.locals.sid as string;
    const productId = parseId(req.params.productId);
    const quantity = parseQuantity(req.body);

    const found = await pool.query('SELECT 1 FROM products WHERE id = $1', [productId]);
    if (found.rowCount === 0) throw new HttpError(404, 'Товар не знайдено');

    await redis
      .multi()
      .hSet(cartKey(sid), String(productId), String(quantity))
      .expire(cartKey(sid), SESSION_TTL_SECONDS)
      .exec();
    res.json(await readCart(sid));
  });

  app.delete('/cart/items/:productId', async (req, res) => {
    const productId = parseId(req.params.productId);
    const removed = await redis.hDel(cartKey(res.locals.sid as string), String(productId));
    if (!removed) throw new HttpError(404, 'Товару немає в кошику');
    res.status(204).end();
  });

  app.post('/orders', async (_req, res) => {
    const order = await createOrder(res.locals.sid as string);
    res.status(201).location(`/orders/${order.id}`).json(order);
  });

  app.get('/orders/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const orders = await pool.query<{ status: string; total_kopecks: string; created_at: Date }>(
      'SELECT status, total_kopecks, created_at FROM orders WHERE id = $1 AND session_id = $2',
      [id, res.locals.sid as string],
    );
    const order = orders.rows[0];
    if (!order) throw new HttpError(404, 'Замовлення не знайдено');

    const items = await pool.query(
      `SELECT i.product_id AS "productId", p.name, i.quantity,
              i.price_kopecks AS "priceKopecks"
         FROM order_items i JOIN products p ON p.id = i.product_id
        WHERE i.order_id = $1 ORDER BY i.product_id`,
      [id],
    );
    res.json({
      id,
      status: order.status,
      totalKopecks: Number(order.total_kopecks),
      createdAt: order.created_at,
      items: items.rows,
    });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Не знайдено' });
  });

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    // Помилки самого Express: зламаний JSON, завелике тіло тощо
    if (
      error instanceof Error &&
      'status' in error &&
      typeof error.status === 'number' &&
      error.status >= 400 &&
      error.status < 500
    ) {
      res.status(error.status).json({ error: 'Некоректний запит' });
      return;
    }
    console.error(error);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  });

  return app;
}
