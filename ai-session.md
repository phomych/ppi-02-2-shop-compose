# Сесії роботи з ШІ

Промпти й відповіді скопійовано без змін. Сесії виконано окремо одна від одної в Claude Sonnet 5.6. Файли із сесій 1–3 лежать у першому коміті.

| № | Завдання | Результат |
|---|---|---|
| 1 | Dockerfile, два файли Compose, .env.example | Основа конфігурації |
| 2 | Nginx | `nginx/nginx.conf` |
| 3 | Код API, обробника й схема бази | `services/api/src/`, `db/init.sql` |
| 4 | Перевірка готової конфігурації | Перевірка бази справжнім входом, перезапуск коду на Windows |

Зведення, тести й перевірку на запущених контейнерах виконав агент Claude Code (Opus 5.6).

Перші три промпти мають однаковий опис архітектури. До нього одразу внесено дві пастки, які знайшлися під час підготовки: в образі `nginx:1.25-alpine` немає `openssl`, а `redis-cli ping` завершується успішно навіть із неправильним паролем.

## Сесія 1. Docker Compose

### Промпт

~~~~text
[РОЛЬ] Ти DevOps-інженер, який готує конфігурації Docker Compose.

[КОНТЕКСТ] Навчальний бекенд інтернет-магазину в Docker Compose, запускається на одному комп'ютері.

Архітектура: nginx (80, 443) -> api (3000, 2 репліки) -> postgres і redis; worker -> postgres.

Спільні домовленості проєкту:
- services/api: Node.js 24, Express 5, TypeScript (ES-модулі), бібліотеки pg і redis. Файли src/server.ts, src/app.ts, src/worker.ts, src/db.ts, src/redis.ts. npm run build компілює src/ у dist/, запуск: node dist/server.js або node dist/worker.js;
- worker використовує той самий Dockerfile, відрізняється лише команда;
- Node.js 24 сам виконує .ts-файли, тому для розробки достатньо node --watch src/server.ts, імпорти пишуться з розширенням .ts;
- змінні середовища застосунку: PORT, POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD, REDIS_HOST, REDIS_PORT, REDIS_PASSWORD;
- застосунок підключається до бази під роллю shop_app, її пароль у .env називається APP_DB_PASSWORD; роль створює db/init.sql командою psql \getenv;
- worker оновлює файл /tmp/heartbeat після кожного циклу, не рідше ніж раз на 5 секунд;
- GET /health повертає { "status": "ok" };
- мережі: frontend (nginx, api) і backend (api, worker, postgres, redis);
- самопідписаний SSL-сертифікат створює одноразовий сервіс certs (образ alpine/openssl) у volume certs, якщо його там ще немає: файли server.crt і server.key.

[ЗАВДАННЯ] Напиши services/api/Dockerfile, services/api/.dockerignore, docker-compose.yml, docker-compose.dev.yml і .env.example.

[ВИМОГИ]
- образи: nginx:1.25-alpine, postgres:16-alpine, redis:7-alpine, застосунок на node:24-alpine;
- Dockerfile: multi-stage, стадії для розробки, збірки й production, процес не від root;
- api: deploy.replicas: 2;
- redis: пароль через requirepass;
- healthcheck для кожного постійного сервісу, зокрема worker, і depends_on з condition: service_healthy;
- cpus і memory (deploy.resources.limits) для кожного сервісу;
- named volumes для даних postgres і redis;
- docker-compose.dev.yml доповнює основний файл: код монтується з диска й перезапускається після змін, відкрито порти бази, redis і налагоджувача Node.js, окремий сервіс postgres-test з базою для тестів.

[ОБМЕЖЕННЯ]
- жодних паролів у файлах, крім порожніх полів у .env.example;
- у робочому режимі назовні відкрито лише порти nginx;
- перевірка redis має не проходити, якщо пароль неправильний (redis-cli ping повертає код 0 навіть для NOAUTH).

[ФОРМАТ ВІДПОВІДІ] Кожен файл в окремому блоці коду з назвою, далі короткий список рішень, які варто перевірити.
~~~~

### Відповідь ШІ (без змін)

~~~~markdown
### `services/api/Dockerfile`

```dockerfile
# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
WORKDIR /app

# Усі залежності (потрібні для розробки та збірки)
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# Розробка
FROM deps AS dev
ENV NODE_ENV=development
COPY . .
USER node
EXPOSE 3000 9229
CMD ["node", "--watch", "src/server.ts"]

# Збірка TypeScript
FROM deps AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Лише production-залежності
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM base AS production
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

### `services/api/.dockerignore`

```gitignore
node_modules
dist
coverage
.git
.env
.env.*
*.log
*.key
*.crt
*.pem
Dockerfile
.dockerignore
```

### `docker-compose.yml`

```yaml
name: shop

x-db-env: &db-env
  POSTGRES_HOST: postgres
  POSTGRES_PORT: "5432"
  POSTGRES_DB: ${POSTGRES_DB:?задайте POSTGRES_DB у .env}
  POSTGRES_USER: shop_app
  POSTGRES_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}

x-app-build: &app-build
  context: ./services/api
  target: production

x-healthcheck: &healthcheck
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 10s

services:
  certs:
    image: alpine/openssl
    restart: "no"
    entrypoint: ["sh", "-c"]
    command:
      - |
        if [ ! -s /certs/server.crt ] || [ ! -s /certs/server.key ]; then
          openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
            -subj "/CN=localhost" \
            -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
            -keyout /certs/server.key -out /certs/server.crt
        fi
    volumes:
      - certs:/certs
    network_mode: none
    deploy:
      resources:
        limits:
          cpus: "0.25"
          memory: 64M

  nginx:
    image: nginx:1.25-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
      - certs:/etc/nginx/certs:ro
    networks: [frontend]
    depends_on:
      certs:
        condition: service_completed_successfully
      api:
        condition: service_healthy
        restart: true
    healthcheck:
      <<: *healthcheck
      test: ["CMD", "curl", "-fsk", "-o", "/dev/null", "https://127.0.0.1/health"]
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 128M

  api:
    image: shop-api:prod
    build: *app-build
    command: ["node", "dist/server.js"]
    init: true
    restart: unless-stopped
    environment:
      <<: *db-env
      PORT: "3000"
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?задайте REDIS_PASSWORD у .env}
    networks: [frontend, backend]
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    healthcheck:
      <<: *healthcheck
      test:
        - CMD
        - node
        - -e
        - "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
    deploy:
      replicas: 2
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

  worker:
    image: shop-worker:prod
    build: *app-build
    command: ["node", "dist/worker.js"]
    init: true
    restart: unless-stopped
    environment: *db-env
    networks: [backend]
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      <<: *healthcheck
      test:
        - CMD
        - node
        - -e
        - "process.exit(Date.now() - require('node:fs').statSync('/tmp/heartbeat').mtimeMs < 15000 ? 0 : 1)"
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB:?задайте POSTGRES_DB у .env}
      POSTGRES_USER: ${POSTGRES_USER:?задайте POSTGRES_USER у .env}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?задайте POSTGRES_PASSWORD у .env}
      APP_DB_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
    networks: [backend]
    healthcheck:
      <<: *healthcheck
      # -h 127.0.0.1: тимчасовий сервер під час ініціалізації не слухає TCP
      test: ["CMD-SHELL", 'pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"']
    deploy:
      resources:
        limits:
          cpus: "1.00"
          memory: 512M

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    environment:
      REDIS_PASSWORD: ${REDIS_PASSWORD:?задайте REDIS_PASSWORD у .env}
    # Через docker-entrypoint.sh, щоб redis-server не працював від root
    command:
      - sh
      - -c
      - exec docker-entrypoint.sh redis-server --requirepass "$$REDIS_PASSWORD" --appendonly yes
    volumes:
      - redis_data:/data
    networks: [backend]
    healthcheck:
      <<: *healthcheck
      test: ["CMD-SHELL", 'REDISCLI_AUTH="$$REDIS_PASSWORD" redis-cli ping | grep -qx PONG']
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

networks:
  frontend:
  backend:

volumes:
  postgres_data:
  redis_data:
  certs:
```

### `docker-compose.dev.yml`

```yaml
services:
  api:
    image: shop-api:dev
    build:
      target: dev
    command: ["node", "--watch", "--inspect=0.0.0.0:9229", "src/server.ts"]
    volumes:
      - ./services/api/src:/app/src:ro
    ports:
      - "127.0.0.1:9229:9229"
    deploy:
      replicas: 1

  worker:
    image: shop-worker:dev
    build:
      target: dev
    command: ["node", "--watch", "--inspect=0.0.0.0:9229", "src/worker.ts"]
    volumes:
      - ./services/api/src:/app/src:ro
    ports:
      - "127.0.0.1:9230:9229"

  postgres:
    ports:
      - "127.0.0.1:5432:5432"

  redis:
    ports:
      - "127.0.0.1:6379:6379"

  postgres-test:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: shop_test
      POSTGRES_USER: ${POSTGRES_USER:?задайте POSTGRES_USER у .env}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?задайте POSTGRES_PASSWORD у .env}
      APP_DB_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}
    volumes:
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
    tmpfs:
      - /var/lib/postgresql/data
    ports:
      - "127.0.0.1:5433:5432"
    networks: [backend]
    healthcheck:
      test: ["CMD-SHELL", 'pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"']
      interval: 5s
      timeout: 5s
      retries: 10
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M
```

### `.env.example`

```dotenv
POSTGRES_DB=shop
# Адміністратор бази (не роль застосунку)
POSTGRES_USER=postgres

# Паролі: згенеруйте кожен окремо, наприклад openssl rand -hex 24
POSTGRES_PASSWORD=
APP_DB_PASSWORD=
REDIS_PASSWORD=
```

### Запуск

```bash
cp .env.example .env   # потім заповніть паролі

# робочий режим
docker compose up -d --build --remove-orphans

# розробка
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

### Що варто перевірити

Я ці файли не запускав. Почніть з `docker compose config`, потім `docker compose ps`.

1. **`tsconfig.json`:** оскільки імпорти мають розширення `.ts`, потрібна опція `"rewriteRelativeImportExtensions": true`. Без неї в `dist/` залишаться імпорти `.ts`, і production не запуститься. Також потрібні `"module": "nodenext"`, `"rootDir": "src"`, `"outDir": "dist"`, `"erasableSyntaxOnly": true`, `"verbatimModuleSyntax": true`, а в `package.json` має бути `"type": "module"`.
2. **`nginx/default.conf`:** я припустив такий шлях. Конфіг має проксіювати `/health` на порту 443 і брати сертифікат із `/etc/nginx/certs/`.
3. **Репліки за nginx:** nginx запам'ятовує IP-адреси `api` під час старту. Якщо після перестворення контейнерів з'являться помилки 502, додайте `resolver 127.0.0.11 valid=10s;` і вкажіть адресу в `proxy_pass` через змінну.
4. **Windows:** `node --watch` може не бачити змін у файлах, змонтованих з диска Windows. Тримайте проєкт у файловій системі WSL2.
5. **Режим розробки:** залишена одна репліка `api`, бо дві не можуть зайняти той самий порт налагоджувача. Після зміни залежностей потрібна повторна збірка.
6. **`db/init.sql`:** виконується лише на порожньому volume. Він не повинен жорстко задавати назву бази, бо `postgres-test` використовує `shop_test`.
7. **Версії образів:** гілка `nginx:1.25` уже не отримує оновлень, а `alpine/openssl` не має зафіксованого тегу. Для навчального проєкту це прийнятно, для реального варто оновити й зафіксувати.
8. **`certs`:** nginx чекає на нього з умовою `service_completed_successfully`, бо сервіс одноразовий. Сертифікат діє 365 днів і сам не поновлюється.
~~~~

### Прийнято

- Порядок запуску: кожен сервіс чекає, доки попередній стане справним.
- Перевірка стану для всіх постійних сервісів. Для обробника замовлень вона дивиться на час зміни файлу `/tmp/heartbeat`.
- Обмеження процесора й пам'яті для кожного сервісу.
- Тестова база в пам'яті, яка щоразу створюється заново.

### Змінено

| Що | Чому |
|---|---|
| Шлях до конфігурації Nginx | Сесія 1 підключала `nginx/default.conf`, а сесія 2 написала `nginx/nginx.conf`: у спільному описі цього шляху не було |
| Перевірка стану Nginx | Була через `/health`, тобто залежала від API й витрачала ліміт запитів |
| Прибрано перезапуск Nginx після оновлення API | Nginx сам дізнається нові адреси. Перевірено: після перестворення обох реплік помилок не було |
| Порт бази для розробки 5434 замість 5432 | Порт 5432 часто зайнятий локальним PostgreSQL |
| Додано сервіс `test` | Тестова база була, але її ніщо не використовувало |
| Порти Nginx можна змінити в `.env` | Порт 80 може бути зайнятий |

## Сесія 2. Nginx

### Промпт

~~~~text
[РОЛЬ] Ти адміністратор, який налаштовує Nginx.

[КОНТЕКСТ] Навчальний бекенд інтернет-магазину в Docker Compose, запускається на одному комп'ютері.

Архітектура: nginx (80, 443) -> api (3000, 2 репліки) -> postgres і redis; worker -> postgres.

Спільні домовленості проєкту:
- services/api: Node.js 24, Express 5, TypeScript (ES-модулі), бібліотеки pg і redis. Файли src/server.ts, src/app.ts, src/worker.ts, src/db.ts, src/redis.ts. npm run build компілює src/ у dist/, запуск: node dist/server.js або node dist/worker.js;
- worker використовує той самий Dockerfile, відрізняється лише команда;
- Node.js 24 сам виконує .ts-файли, тому для розробки достатньо node --watch src/server.ts, імпорти пишуться з розширенням .ts;
- змінні середовища застосунку: PORT, POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD, REDIS_HOST, REDIS_PORT, REDIS_PASSWORD;
- застосунок підключається до бази під роллю shop_app, її пароль у .env називається APP_DB_PASSWORD; роль створює db/init.sql командою psql \getenv;
- worker оновлює файл /tmp/heartbeat після кожного циклу, не рідше ніж раз на 5 секунд;
- GET /health повертає { "status": "ok" };
- мережі: frontend (nginx, api) і backend (api, worker, postgres, redis);
- самопідписаний SSL-сертифікат створює одноразовий сервіс certs (образ alpine/openssl) у volume certs, якщо його там ще немає: файли server.crt і server.key.

[ЗАВДАННЯ] Напиши nginx/nginx.conf, повний файл для nginx:1.25-alpine.

[ВИМОГИ]
- reverse proxy до api на порту 3000, запити розподіляються між двома репліками;
- якщо контейнери api перестворено з новими IP-адресами, nginx працює далі без перезапуску;
- обмеження 10 запитів за секунду на IP, у разі перевищення відповідь 429;
- gzip для JSON;
- HTTP на 80 і HTTPS на 443 із сертифікатом /etc/nginx/certs/server.crt та ключем server.key, обидва порти обслуговують API;
- застосунок отримує справжню IP-адресу клієнта і протокол;
- /nginx-health відповідає 200 без звернення до api і без обмеження частоти, для healthcheck.

[ОБМЕЖЕННЯ] Лише можливості безкоштовної версії 1.25, без сторонніх модулів.

[ФОРМАТ ВІДПОВІДІ] Один файл у блоці коду, далі короткий список рішень, які варто перевірити.
~~~~

### Відповідь ШІ (без змін)

~~~~markdown
```nginx
# nginx/nginx.conf, монтується як /etc/nginx/nginx.conf
user  nginx;
worker_processes  auto;

error_log  /var/log/nginx/error.log warn;
pid        /var/run/nginx.pid;

events {
    worker_connections  1024;
}

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;

    log_format main '$remote_addr [$time_local] "$request" $status '
                    'upstream=$upstream_addr time=$request_time';
    access_log /var/log/nginx/access.log main;

    server_tokens off;

    # Вбудований DNS Docker. Ім'я api перевіряється повторно кожні 5 с
    resolver 127.0.0.11 valid=5s ipv6=off;
    resolver_timeout 2s;

    # 10 запитів за секунду на IP
    limit_req_zone $binary_remote_addr zone=per_ip:10m rate=10r/s;
    limit_req_status 429;
    limit_req_log_level warn;

    gzip on;
    gzip_types application/json;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_vary on;

    server {
        listen 80 default_server;
        listen 443 ssl default_server;
        server_name _;

        ssl_certificate     /etc/nginx/certs/server.crt;
        ssl_certificate_key /etc/nginx/certs/server.key;
        ssl_protocols       TLSv1.2 TLSv1.3;
        ssl_session_cache   shared:SSL:10m;
        ssl_session_timeout 1h;

        # Healthcheck самого nginx: без api і без ліміту
        location = /nginx-health {
            access_log off;
            default_type text/plain;
            return 200 "ok\n";
        }

        location / {
            limit_req zone=per_ip burst=9 nodelay;

            # Змінна змушує nginx резолвити api під час роботи, а не лише на старті
            set $api_url http://api:3000;
            proxy_pass $api_url;

            proxy_http_version 1.1;
            proxy_set_header Host              $host;
            proxy_set_header X-Real-IP         $remote_addr;
            # Перезаписуємо, а не доповнюємо: значенню від клієнта не довіряємо
            proxy_set_header X-Forwarded-For   $remote_addr;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header X-Forwarded-Host  $host;

            proxy_connect_timeout 2s;
            proxy_send_timeout    30s;
            proxy_read_timeout    30s;
            proxy_next_upstream   error timeout;
            proxy_next_upstream_tries 2;
        }
    }
}
```

Конфігурацію я не запускав. Після старту перевірте її командою `docker compose exec nginx nginx -t`.

**Що варто перевірити**

- **Express:** у `src/app.ts` потрібен `app.set('trust proxy', 1)`, інакше `req.ip` буде адресою nginx.
- **IP клієнта на Windows:** з Docker Desktop nginx зазвичай бачить адресу внутрішнього шлюзу Docker, а не клієнта. Тоді всі клієнти ділять один ліміт, і конфігурацією nginx це не виправити.
- **Балансування:** блок `upstream` з `resolve` у безкоштовній 1.25 недоступний, тому використано `proxy_pass` зі змінною. Запити мають розподілятися приблизно порівну, це видно в полі `upstream=` логів. Keepalive до api за такої схеми немає.
- **Перестворення api:** приблизно 5 с після зміни адрес можливі помилки 502 або 504.
- **Ліміт:** `burst=9 nodelay` пропускає до 10 одночасних запитів, решту одразу відхиляє з 429. Перевірка:
  ```bash
  seq 30 | xargs -P30 -I{} curl -s -o /dev/null -w "%{http_code}\n" http://localhost/health
  ```
- **Gzip:** відповіді, менші за 1024 байти (зокрема `/health`), не стискаються.
- **Compose:**
  - volume `certs` монтується в `/etc/nginx/certs:ro`;
  - nginx залежить від `certs` з умовою `service_completed_successfully`;
  - для healthcheck підійде `wget -qO /dev/null http://127.0.0.1/nginx-health` (саме `127.0.0.1`, бо nginx тут не слухає IPv6).
- **HTTP і HTTPS:** порт 80 навмисно не перенаправляє на 443, бо за вимогами обидва обслуговують API.
~~~~

### Прийнято

Увесь файл, крім одного значення. Розподіл запитів, ліміт і HTTPS запрацювали з першого разу.

### Змінено

Поріг стиснення `gzip_min_length` зменшено з 1024 до 256 байтів. Список товарів займає 310 байтів, тому з початковим значенням стиснення було ввімкнене, але ніколи не спрацьовувало.

## Сесія 3. Код API та обробника

### Промпт

~~~~text
[РОЛЬ] Ти досвідчений Node.js/TypeScript розробник.

[КОНТЕКСТ] Навчальний бекенд інтернет-магазину в Docker Compose, запускається на одному комп'ютері.

Архітектура: nginx (80, 443) -> api (3000, 2 репліки) -> postgres і redis; worker -> postgres.

Спільні домовленості проєкту:
- services/api: Node.js 24, Express 5, TypeScript (ES-модулі), бібліотеки pg і redis. Файли src/server.ts, src/app.ts, src/worker.ts, src/db.ts, src/redis.ts. npm run build компілює src/ у dist/, запуск: node dist/server.js або node dist/worker.js;
- worker використовує той самий Dockerfile, відрізняється лише команда;
- Node.js 24 сам виконує .ts-файли, тому для розробки достатньо node --watch src/server.ts, імпорти пишуться з розширенням .ts;
- змінні середовища застосунку: PORT, POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD, REDIS_HOST, REDIS_PORT, REDIS_PASSWORD;
- застосунок підключається до бази під роллю shop_app, її пароль у .env називається APP_DB_PASSWORD; роль створює db/init.sql командою psql \getenv;
- worker оновлює файл /tmp/heartbeat після кожного циклу, не рідше ніж раз на 5 секунд;
- GET /health повертає { "status": "ok" };
- мережі: frontend (nginx, api) і backend (api, worker, postgres, redis);
- самопідписаний SSL-сертифікат створює одноразовий сервіс certs (образ alpine/openssl) у volume certs, якщо його там ще немає: файли server.crt і server.key.

[ЗАВДАННЯ] Напиши db/init.sql і файли src/server.ts, src/app.ts, src/worker.ts, src/db.ts, src/redis.ts.

[ВИМОГИ]
- таблиці: products (назва, ціна в копійках, залишок), orders (сесія, статус, сума в копійках), order_items (ціна на момент замовлення); кілька товарів для прикладу;
- сесія анонімна: cookie sid (HttpOnly, SameSite=Lax, Secure для HTTPS), дані сесії й кошик лежать у Redis і живуть 24 години;
- GET /products; GET /cart; PUT /cart/items/:productId з тілом { "quantity": 2 }; DELETE /cart/items/:productId;
- POST /orders створює замовлення зі статусом pending з кошика і очищає кошик; GET /orders/:id показує лише замовлення своєї сесії;
- worker бере pending-замовлення: якщо товару вистачає, зменшує залишок і ставить confirmed, інакше rejected. Усе в транзакції, кілька worker не беруть одне замовлення двічі;
- 400 для неправильних даних, 404 для відсутнього, 500 без подробиць; тексти помилок українською;
- кожна відповідь має заголовок X-Instance з назвою контейнера, щоб було видно роботу двох реплік;
- коректне завершення за SIGTERM.

[ОБМЕЖЕННЯ] TypeScript strict, лише синтаксис, який Node.js виконує без компіляції (erasableSyntaxOnly). З бібліотек лише express, pg і redis. SQL лише з параметрами.

[ФОРМАТ ВІДПОВІДІ] Кожен файл в окремому блоці коду з назвою, далі короткий список рішень, які варто перевірити.
~~~~

### Відповідь ШІ (без змін)

~~~~markdown
## db/init.sql

```sql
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
```

## src/db.ts

```ts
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
```

## src/redis.ts

```ts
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
```

## src/app.ts

```ts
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
```

## src/server.ts

```ts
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
```

## src/worker.ts

```ts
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
```

## Що варто перевірити

Код я не запускав і не компілював.

1. **Збірка.** У `tsconfig.json` потрібні `rewriteRelativeImportExtensions` (щоб у `dist/` імпорти стали `.js`), `erasableSyntaxOnly`, `verbatimModuleSyntax`, `strict` і `module: "nodenext"`, а в `package.json` `"type": "module"`. Код розрахований на `redis` 5; також потрібні `@types/express`, `@types/pg`, `@types/node`.
2. **Compose.** Для api і worker задайте `POSTGRES_USER=shop_app` і `POSTGRES_PASSWORD=${APP_DB_PASSWORD}`. Контейнеру postgres теж потрібна `APP_DB_PASSWORD`. Якщо volume бази вже існує, `init.sql` не виконається.
3. **nginx** має передавати `proxy_set_header X-Forwarded-Proto $scheme;`, інакше cookie не отримає `Secure`.
4. **X-Instance.** Переконайтеся, що заголовок містить назву на кшталт `…-api-1`. Якщо PTR-запит не спрацює, буде ID контейнера.
5. **Сесія** живе 24 години від останнього запиту до `/cart` чи `/orders`. Після її завершення старі замовлення стають недоступними.
6. **Кошик.** Якщо api аварійно зупиниться між очищенням кошика і `COMMIT`, кошик загубиться.
7. **Залишок** перевіряє лише worker, тому в кошик можна покласти більше, ніж є на складі (до 99).
8. **Heartbeat** оновлюється і після невдалого циклу: він показує, що цикл живий, а не що база доступна.
9. **SIGTERM.** У Dockerfile і Compose запускайте `node` напряму в exec-формі (`["node", "dist/server.js"]`), а не через `npm start`.
~~~~

### Прийнято

Логіку прийнято без змін: код скомпілювався з першого разу й пройшов усі тести. Найважливіше: кошик читається й очищається однією дією, тому подвійний запит не створює два замовлення, а кілька обробників не беруть одне замовлення двічі.

### Змінено

Функцію `processNextOrder` винесено з `worker.ts` в окремий файл. `worker.ts` одразу запускає нескінченний цикл, тому перевірити його тестом було неможливо.

## Сесія 4. Перевірка конфігурації

### Промпт

~~~~text
[РОЛЬ] Ти DevOps-інженер, який проводить code review конфігурацій.

[КОНТЕКСТ] Навчальний бекенд інтернет-магазину: nginx -> api (2 репліки) -> postgres і redis, окремий worker. Запускається на одному комп'ютері, також на Windows із Docker Desktop. Версії nginx 1.25, postgres 16 і redis 7 задав викладач. Два порти nginx (80 і 443) мають обслуговувати API без перенаправлення.

[ЗАВДАННЯ] Знайди помилки й слабкі місця в конфігурації нижче.

services/api/Dockerfile
~~~
# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
WORKDIR /app

# Усі залежності (потрібні для розробки та збірки)
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# Розробка
FROM deps AS dev
ENV NODE_ENV=development
COPY . .
USER node
EXPOSE 3000 9229
CMD ["node", "--watch", "src/server.ts"]

# Збірка TypeScript
FROM deps AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Лише production-залежності
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM base AS production
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
~~~

docker-compose.yml
~~~
name: shop

x-db-env: &db-env
  POSTGRES_HOST: postgres
  POSTGRES_PORT: "5432"
  POSTGRES_DB: ${POSTGRES_DB:?задайте POSTGRES_DB у .env}
  POSTGRES_USER: shop_app
  POSTGRES_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}

x-app-build: &app-build
  context: ./services/api
  target: production

x-healthcheck: &healthcheck
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 10s

services:
  certs:
    image: alpine/openssl
    restart: "no"
    entrypoint: ["sh", "-c"]
    command:
      - |
        if [ ! -s /certs/server.crt ] || [ ! -s /certs/server.key ]; then
          openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
            -subj "/CN=localhost" \
            -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
            -keyout /certs/server.key -out /certs/server.crt
        fi
    volumes:
      - certs:/certs
    network_mode: none
    deploy:
      resources:
        limits:
          cpus: "0.25"
          memory: 64M

  nginx:
    image: nginx:1.25-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - certs:/etc/nginx/certs:ro
    networks: [frontend]
    depends_on:
      certs:
        condition: service_completed_successfully
      api:
        condition: service_healthy
    healthcheck:
      <<: *healthcheck
      test: ["CMD", "wget", "-qO", "/dev/null", "http://127.0.0.1/nginx-health"]
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 128M

  api:
    image: shop-api:prod
    build: *app-build
    command: ["node", "dist/server.js"]
    init: true
    restart: unless-stopped
    environment:
      <<: *db-env
      PORT: "3000"
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?задайте REDIS_PASSWORD у .env}
    networks: [frontend, backend]
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    healthcheck:
      <<: *healthcheck
      test:
        - CMD
        - node
        - -e
        - "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
    deploy:
      replicas: 2
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

  worker:
    image: shop-worker:prod
    build: *app-build
    command: ["node", "dist/worker.js"]
    init: true
    restart: unless-stopped
    environment: *db-env
    networks: [backend]
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      <<: *healthcheck
      test:
        - CMD
        - node
        - -e
        - "process.exit(Date.now() - require('node:fs').statSync('/tmp/heartbeat').mtimeMs < 15000 ? 0 : 1)"
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB:?задайте POSTGRES_DB у .env}
      POSTGRES_USER: ${POSTGRES_USER:?задайте POSTGRES_USER у .env}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?задайте POSTGRES_PASSWORD у .env}
      APP_DB_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
    networks: [backend]
    healthcheck:
      <<: *healthcheck
      # -h 127.0.0.1: тимчасовий сервер під час ініціалізації не слухає TCP
      test: ["CMD-SHELL", 'pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"']
    deploy:
      resources:
        limits:
          cpus: "1.00"
          memory: 512M

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    environment:
      REDIS_PASSWORD: ${REDIS_PASSWORD:?задайте REDIS_PASSWORD у .env}
    # Через docker-entrypoint.sh, щоб redis-server не працював від root
    command:
      - sh
      - -c
      - exec docker-entrypoint.sh redis-server --requirepass "$$REDIS_PASSWORD" --appendonly yes
    volumes:
      - redis_data:/data
    networks: [backend]
    healthcheck:
      <<: *healthcheck
      test: ["CMD-SHELL", 'REDISCLI_AUTH="$$REDIS_PASSWORD" redis-cli ping | grep -qx PONG']
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

networks:
  frontend:
  backend:

volumes:
  postgres_data:
  redis_data:
  certs:
~~~

docker-compose.dev.yml
~~~
services:
  api:
    image: shop-api:dev
    build:
      target: dev
    command: ["node", "--watch", "--inspect=0.0.0.0:9229", "src/server.ts"]
    volumes:
      - ./services/api/src:/app/src:ro
    ports:
      - "127.0.0.1:9229:9229"
    deploy:
      replicas: 1

  worker:
    image: shop-worker:dev
    build:
      target: dev
    command: ["node", "--watch", "--inspect=0.0.0.0:9229", "src/worker.ts"]
    volumes:
      - ./services/api/src:/app/src:ro
    ports:
      - "127.0.0.1:9230:9229"

  postgres:
    ports:
      - "127.0.0.1:5434:5432" # 5432 часто зайнятий локальним PostgreSQL

  redis:
    ports:
      - "127.0.0.1:6379:6379"

  postgres-test:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: shop_test
      POSTGRES_USER: ${POSTGRES_USER:?задайте POSTGRES_USER у .env}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?задайте POSTGRES_PASSWORD у .env}
      APP_DB_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}
    volumes:
      - ./db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
    tmpfs:
      - /var/lib/postgresql/data
    ports:
      - "127.0.0.1:5433:5432"
    networks: [backend]
    healthcheck:
      test: ["CMD-SHELL", 'pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"']
      interval: 5s
      timeout: 5s
      retries: 10
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M

  # Запуск: docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm test
  test:
    profiles: [test]
    image: shop-api:dev
    build:
      context: ./services/api
      target: dev
    command: ["npm", "test"]
    environment:
      POSTGRES_HOST: postgres-test
      POSTGRES_PORT: "5432"
      POSTGRES_DB: shop_test
      POSTGRES_USER: shop_app
      POSTGRES_PASSWORD: ${APP_DB_PASSWORD:?задайте APP_DB_PASSWORD у .env}
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?задайте REDIS_PASSWORD у .env}
    volumes:
      - ./services/api/src:/app/src:ro
      - ./services/api/tests:/app/tests:ro
    networks: [backend]
    depends_on:
      postgres-test:
        condition: service_healthy
      redis:
        condition: service_healthy
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 256M
~~~

nginx/nginx.conf
~~~
# nginx/nginx.conf, монтується як /etc/nginx/nginx.conf
user  nginx;
worker_processes  auto;

error_log  /var/log/nginx/error.log warn;
pid        /var/run/nginx.pid;

events {
    worker_connections  1024;
}

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;

    log_format main '$remote_addr [$time_local] "$request" $status '
                    'upstream=$upstream_addr time=$request_time';
    access_log /var/log/nginx/access.log main;

    server_tokens off;

    # Вбудований DNS Docker. Ім'я api перевіряється повторно кожні 5 с
    resolver 127.0.0.11 valid=5s ipv6=off;
    resolver_timeout 2s;

    # 10 запитів за секунду на IP
    limit_req_zone $binary_remote_addr zone=per_ip:10m rate=10r/s;
    limit_req_status 429;
    limit_req_log_level warn;

    gzip on;
    gzip_types application/json;
    gzip_min_length 256;
    gzip_proxied any;
    gzip_vary on;

    server {
        listen 80 default_server;
        listen 443 ssl default_server;
        server_name _;

        ssl_certificate     /etc/nginx/certs/server.crt;
        ssl_certificate_key /etc/nginx/certs/server.key;
        ssl_protocols       TLSv1.2 TLSv1.3;
        ssl_session_cache   shared:SSL:10m;
        ssl_session_timeout 1h;

        # Healthcheck самого nginx: без api і без ліміту
        location = /nginx-health {
            access_log off;
            default_type text/plain;
            return 200 "ok\n";
        }

        location / {
            limit_req zone=per_ip burst=9 nodelay;

            # Змінна змушує nginx резолвити api під час роботи, а не лише на старті
            set $api_url http://api:3000;
            proxy_pass $api_url;

            proxy_http_version 1.1;
            proxy_set_header Host              $host;
            proxy_set_header X-Real-IP         $remote_addr;
            # Перезаписуємо, а не доповнюємо: значенню від клієнта не довіряємо
            proxy_set_header X-Forwarded-For   $remote_addr;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header X-Forwarded-Host  $host;

            proxy_connect_timeout 2s;
            proxy_send_timeout    30s;
            proxy_read_timeout    30s;
            proxy_next_upstream   error timeout;
            proxy_next_upstream_tries 2;
        }
    }
}
~~~

[ВИМОГИ]
- не більше ніж 6 зауважень, від найважливішого;
- для кожного: файл і параметр, що станеться на практиці, команда для перевірки, як виправити;
- якщо проблема лише теоретична, так і напиши.

[ОБМЕЖЕННЯ] Не додавай нових сервісів. Те, що зроблено правильно, не записуй як зауваження.

[ФОРМАТ ВІДПОВІДІ] Нумерований список українською.
~~~~

### Відповідь ШІ (без змін)

~~~~markdown
Це статичний огляд: команд я не запускав. Вони розраховані на PowerShell або bash.

1. **`docker-compose.dev.yml`, `api` і `worker`: `node --watch` із bind mount `./services/api/src`**

   **Що станеться:** якщо проєкт лежить на диску Windows (`C:\...`), а Docker Desktop працює через WSL2, події зміни файлів не доходять до контейнера. Ви зберігаєте файл, а процес працює зі старим кодом.

   **Перевірка:** запустіть стек, змініть будь-який файл у `src` і подивіться, чи з'явиться перезапуск у логах.
   ```
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
   docker compose -f docker-compose.yml -f docker-compose.dev.yml logs -f api worker
   ```

   **Виправлення:** тримати проєкт у файловій системі WSL2 або замінити bind mount на Compose Watch (для `worker` так само):
   ```yaml
   api:
     develop:
       watch:
         - action: sync
           path: ./services/api/src
           target: /app/src
   ```
   У стадії `dev` також потрібне `COPY --chown=node:node . .`. Запуск: `docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build --watch`.

2. **`docker-compose.yml`, `postgres.healthcheck`: `pg_isready`**

   **Що станеться:** `pg_isready` не перевіряє ні роль, ні пароль. Якщо `init.sql` впаде під час першого запуску, після рестарту ініціалізація вже не повториться. Postgres стане `healthy`, а `api` і `worker` не зможуть увійти. Те саме буде, якщо змінити `APP_DB_PASSWORD` після створення тому. Проблема проявляється лише в цих двох випадках.

   **Перевірка:** тут потрібен `-h postgres`, бо для `127.0.0.1` образ за замовчуванням пароль не питає.
   ```
   docker compose exec postgres sh -c 'PGPASSWORD=$APP_DB_PASSWORD psql -h postgres -U shop_app -d $POSTGRES_DB -l'
   ```

   **Виправлення:**
   ```yaml
   test: ["CMD-SHELL", 'PGPASSWORD="$$APP_DB_PASSWORD" psql -h postgres -U shop_app -d "$$POSTGRES_DB" -qtAc "select 1"']
   ```
   Це лише виявляє проблему. Щоб її усунути, змініть пароль через `ALTER ROLE` або перестворіть том (дані буде втрачено).

3. **`docker-compose.dev.yml`, `test.environment.REDIS_HOST: redis`**

   **Що станеться:** Postgres для тестів окремий, а Redis спільний із розробкою. Тести можуть бачити чужі ключі, а очищення бази зітре dev-дані. Чи це відбувається, залежить від коду тестів, якого я не бачив.

   **Перевірка:** порівняйте список ключів до і після тестів.
   ```
   docker compose exec redis sh -c 'REDISCLI_AUTH=$REDIS_PASSWORD redis-cli --scan'
   docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm test
   ```

   **Виправлення:** дати тестам окрему логічну базу (`REDIS_DB: "1"`) або префікс ключів. Застосунок має це підтримувати. Від `FLUSHALL` окрема база не захистить.

4. **`nginx/nginx.conf`, `limit_req_zone $binary_remote_addr` на Docker Desktop**

   **Що станеться:** nginx зазвичай бачить не IP клієнта, а внутрішню адресу Docker. Тоді ліміт 10 запитів/с стає спільним для всіх, а `X-Real-IP` і `X-Forwarded-For` не несуть корисної інформації. Якщо звертатися лише зі свого комп'ютера, практичної шкоди майже немає.

   **Перевірка:** зробіть запити з комп'ютера та з іншого пристрою в мережі й порівняйте адреси в логах.
   ```
   docker compose logs --tail 20 nginx
   ```

   **Виправлення:** самим `nginx.conf` справжню адресу не відновити. Зафіксуйте це обмеження в README, а ліміт по IP перевіряйте на Linux-хості.

5. **`docker-compose.yml`, `redis.command`: немає `--maxmemory` при ліміті контейнера 256M**

   **Що станеться:** коли даних стане багато, контейнер уб'є OOM killer. Після рестарту він знову завантажить AOF і може впасти повторно. **Для навчального навантаження проблема теоретична.**

   **Перевірка:** значення `0` означає, що обмеження немає.
   ```
   docker compose exec redis sh -c 'REDISCLI_AUTH=$REDIS_PASSWORD redis-cli config get maxmemory'
   ```

   **Виправлення:** додати `--maxmemory 128mb --maxmemory-policy noeviction`. Тоді замість падіння будуть помилки запису. Якщо Redis використовується лише як кеш, підійде `allkeys-lru`.

6. **`docker-compose.yml`, `certs.command`: перевіряється лише наявність файлів**

   **Що станеться:** через 365 днів сертифікат прострочиться, але не перевипуститься. **Якщо проєкт живе менше року, проблема теоретична.**

   **Перевірка:**
   ```
   docker compose run --rm --entrypoint openssl certs x509 -enddate -noout -in /certs/server.crt
   ```

   **Виправлення:** замінити умову і після перевипуску виконати `docker compose restart nginx`:
   ```sh
   if ! openssl x509 -checkend 2592000 -noout -in /certs/server.crt || [ ! -s /certs/server.key ]; then
   ```

**Чого я не бачив:** `.dockerignore`, `db/init.sql`, `package.json` і код застосунку. Особливо перевірте, що `.dockerignore` виключає `node_modules`. Інакше `COPY . .` у стадії `dev` може перезаписати Linux-залежності версіями з Windows.
~~~~

### Перевірка зауважень

| № | Зауваження | Що показала перевірка | Рішення |
|---|---|---|---|
| 1 | На Windows `node --watch` не бачить змін | Так: через 10 секунд після зміни файлу працював старий код | Прийнято в іншому вигляді. Код і далі підключено з диска, а за змінами стежить Compose і перезапускає контейнер. Зміна видна приблизно за 5 секунд |
| 2 | `pg_isready` не помічає неправильного пароля | Так: усі контейнери були здорові, а `/products` відповідав 500 | Прийнято: перевірка входить у базу під роллю застосунку |
| 3 | Redis спільний для тестів і розробки | Тести додали 27 ключів, чужих не змінили | Відхилено: сесії мають випадкові номери й самі зникають за 24 години |
| 4 | На Docker Desktop усі клієнти мають одну адресу | Так, у журналі Nginx видно 172.31.0.1 | Налаштуванням не виправити. Описано в README |
| 5 | Redis без `maxmemory` | Обмеження справді немає | Відхилено: сам ШІ вважає проблему теоретичною |
| 6 | Сертифікат не оновлюється через рік | Так | Відхилено для навчального проєкту. У README сказано, як створити новий |
