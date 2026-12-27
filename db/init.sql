-- Виконується лише під час першої ініціалізації порожнього volume бази
\getenv app_password APP_DB_PASSWORD
\if :{?app_password}
\else
  DO $$ BEGIN RAISE EXCEPTION 'Не задано APP_DB_PASSWORD'; END $$;
\endif

CREATE ROLE shop_app LOGIN PASSWORD :'app_password';

CREATE TABLE products (
    id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text    NOT NULL,
    price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
    stock         integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE orders (
    id            integer     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id    text        NOT NULL,
    status        text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'confirmed', 'rejected')),
    total_kopecks bigint      NOT NULL CHECK (total_kopecks > 0),
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX orders_pending_idx ON orders (id) WHERE status = 'pending';

CREATE TABLE order_items (
    order_id      integer NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id    integer NOT NULL REFERENCES products (id),
    quantity      integer NOT NULL CHECK (quantity > 0),
    price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
    PRIMARY KEY (order_id, product_id)
);

-- Мінімальні права для застосунку
GRANT SELECT, UPDATE (stock) ON products TO shop_app;
GRANT SELECT, INSERT, UPDATE (status) ON orders TO shop_app;
GRANT SELECT, INSERT ON order_items TO shop_app;

INSERT INTO products (name, price_kopecks, stock) VALUES
    ('Механічна клавіатура', 249900, 10),
    ('Бездротова миша',       79900, 25),
    ('Монітор 27"',          899900,  3),
    ('Кабель USB-C',          19900,  0);  -- щоб перевірити rejected
