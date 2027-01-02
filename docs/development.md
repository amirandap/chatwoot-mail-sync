# Despliegue y desarrollo

[← Back to the README](../README.md)

## Estructura

```
apps/api/            server.ts (HTTP, Fastify) + worker.ts (BullMQ) — dos procesos separados
packages/core/        lógica pura: threading, dedupe, loop prevention, cifrado
packages/gmail/        adapter de Gmail (OAuth, history API, envío, watch)
packages/chatwoot/     cliente REST + tipos de webhook de Chatwoot
packages/database/     Postgres: schema, migraciones, repositorios
```

## Corriendo junto a Chatwoot

Este servicio se despliega **al lado de una instancia de Chatwoot existente**, reusando su
infra en vez de traer la propia — igual que Chatwoot separa su proceso web de Sidekiq,
`server.ts` (HTTP) y `worker.ts` (BullMQ) son dos procesos independientes acá:

- **Redis**: se reusa el MISMO Redis que ya usa el Sidekiq de Chatwoot. BullMQ namespacea
  todas sus keys bajo `REDIS_PREFIX` (default `chatwoot_mail_sync`), así que nunca choca con
  las keys `queue:*`/`cron_jobs`/etc de Sidekiq — no hace falta un Redis aparte.
- **Postgres**: base de datos **separada** en el mismo server Postgres de Chatwoot (nunca la
  `chatwoot_production` — este servicio tiene su propio schema/migraciones en
  `packages/database/migrations`, mezclarlo arriesgaría chocar con las migraciones Rails de
  Chatwoot).
- **Deploy**: 2 procesos — `node apps/api/dist/server.js` (HTTP) y
  `node apps/api/dist/worker.js` (jobs) — como 2 servicios systemd/pm2/containers, igual que
  Chatwoot ya corre `web` + `sidekiq` por separado.

Ver `.env.example` para el detalle de cada variable. Puerto, reintentos, concurrencia, cuota de
Gmail y renovación del watch se ajustan ahí; no hace falta tocar código.

### Con Docker Compose

```bash
cp .env.example .env.local              # configuración de la aplicación
cp docker-compose.env.example .env      # puertos, memoria y red de Chatwoot
docker compose run --rm api npm run migrate
docker compose up -d --build
```

`docker-compose.override.yml` conecta los contenedores a la red de Chatwoot (`CHATWOOT_NETWORK`).
El puerto se publica solo en `127.0.0.1`; cambia `API_HOST_BIND` si el proxy está en otra máquina.

## Setup local (con Chatwoot ya corriendo)

```bash
cp .env.example .env.local
# completar TOKEN_ENCRYPTION_KEY (openssl rand -hex 32), GOOGLE_*, CHATWOOT_*
# DATABASE_URL/REDIS_URL apuntando a la infra existente de Chatwoot
npm install
npm run migrate
npm run dev          # proceso HTTP
npm run dev:worker    # proceso de jobs (otra terminal)
```

## Setup local (sin Chatwoot — desarrollo aislado)

Para iterar sin depender de una instancia real, el overlay `docker-compose.dev.yml` levanta
Postgres/Redis descartables — **nunca usar este overlay contra un Chatwoot de verdad**:

```bash
cp .env.example .env.local
# DATABASE_URL=postgres://mailsync:mailsync@localhost:5433/chatwoot_mail_sync
# REDIS_URL=redis://localhost:6380
npm install
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres redis
npm run migrate
npm run dev
npm run dev:worker
```

## Comandos

```bash
npm run dev          # proceso HTTP, con watch
npm run dev:worker    # proceso de jobs, con watch
npm run build         # build de todos los workspaces
npm run migrate        # aplica migraciones SQL pendientes (packages/database/migrations)
npm run typecheck      # tsc --build sobre todo el repo
npm test               # pruebas (ejecuta antes `npm run build`)
```
