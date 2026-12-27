import pg from 'pg';
import type { PoolClient } from 'pg';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Не задано змінну середовища ${name}`);
  return value;
}

export const pool = new pg.Pool({
  host: requireEnv('POSTGRES_HOST'),
  port: Number(requireEnv('POSTGRES_PORT')),
  database: requireEnv('POSTGRES_DB'),
  user: requireEnv('POSTGRES_USER'),
  password: requireEnv('POSTGRES_PASSWORD'),
  connectionTimeoutMillis: 2000,
  statement_timeout: 3000,
  query_timeout: 4000,
});

// Без обробника розрив простою з'єднання завершив би процес
pool.on('error', (error) => console.error('Помилка PostgreSQL:', error.message));

export async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
