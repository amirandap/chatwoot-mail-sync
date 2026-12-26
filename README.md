# chatwoot-mail-sync

Gmail ↔ Chatwoot como dos vistas del mismo buzón — bridge open-source con Gmail API +
`historyId`/Pub/Sub (no IMAP polling) y la API/webhooks de Chatwoot.

Estado: **Fase 1A** (scaffold + circuito Gmail → Chatwoot funcional). Ver `docs/spec.md`
para la especificación completa (fases 1B-2D siguen pendientes).

## Qué hace

- Cada correo nuevo de Gmail aparece como mensaje en un inbox de Chatwoot, con su conversación.
- Las respuestas escritas en Chatwoot salen por Gmail en el mismo hilo.
- Guarda el avance por lotes y espera cuando Gmail corta por cuota, así que se recupera solo
  después de una caída larga (mientras Gmail conserve el historial; si ya no, importa los
  `GMAIL_RECOVERY_MAX_MESSAGES` más recientes).
- Un correo importado desde Gmail nunca se vuelve a enviar.

Requisitos: Node 22+, PostgreSQL, Redis, una instancia de Chatwoot y un proyecto de Google Cloud.

## Seguridad: léelo antes de exponerlo

La aplicación **no autentica** las rutas de administración (`/mailboxes*`, `/health`) ni el push
de Gmail (`/webhooks/gmail`); solo `/webhooks/chatwoot` verifica firma. Eso es trabajo del
reverse proxy. Publica únicamente lo necesario y niega el resto. Ejemplo con nginx:

```nginx
location = /webhooks/chatwoot    { proxy_pass http://127.0.0.1:8080; }
location = /oauth/gmail/callback { proxy_pass http://127.0.0.1:8080; }
location ~ "^/mailboxes/[0-9a-fA-F-]{36}/oauth/start$" { proxy_pass http://127.0.0.1:8080; }
location = /webhooks/gmail {
    # Secreto largo y aleatorio; úsalo también en la URL de la push subscription (?token=...)
    if ($arg_token != "CAMBIA_ESTE_SECRETO") { return 403; }
    proxy_pass http://127.0.0.1:8080;
}
location / { return 404; }
```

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

## Google Cloud — qué hay que crear

1. **Proyecto GCP** con Gmail API y Cloud Pub/Sub habilitadas.
2. **OAuth client (Web application)** — Credentials → Create OAuth client ID. Callback:
   `<GOOGLE_REDIRECT_URI>` (debe ser exactamente lo que hay en `.env.local`). **No se puede
   crear por `gcloud` CLI** (no hay comando para un OAuth client "Web application" genérico,
   solo para casos de IAP) — es el único paso que sí o sí va por
   [Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
3. **Pub/Sub topic**, y darle permiso de publish a la service account de Gmail:
   ```bash
   gcloud pubsub topics create gmail-push
   gcloud pubsub topics add-iam-policy-binding gmail-push \
     --member="serviceAccount:gmail-api-push@system.gserviceaccount.com" \
     --role="roles/pubsub.publisher"
   ```
   ⚠️ **Si tu organización de Google Workspace tiene la Org Policy
   `iam.allowedPolicyMemberDomains`** (restringe qué dominios pueden recibir roles IAM), este
   paso falla con `FAILED_PRECONDITION: ... is not in permitted organization` — porque
   `gmail-api-push@system.gserviceaccount.com` es de Google, no de tu dominio. La política
   solo admite permitir por customer ID, no por cuenta individual, así que la única salida es
   desactivar la restricción **a nivel proyecto** (no toca el resto de la org):
   ```bash
   cat > /tmp/no-domain-restriction.yaml <<'EOF'
   constraint: constraints/iam.allowedPolicyMemberDomains
   listPolicy:
     allValues: ALLOW
   EOF
   gcloud resource-manager org-policies set-policy /tmp/no-domain-restriction.yaml --project=<tu-proyecto>
   ```
   Necesita el rol **Org Policy Administrator** — un Editor/Owner del proyecto sin ese rol no
   alcanza. Tarda 1-2 minutos en propagar (el `add-iam-policy-binding` de arriba puede seguir
   fallando hasta que propague). El binding que resulta NO se revoca solo si después volvés a
   restaurar la política heredada — revertirla es opcional y seguro hacerlo después.
4. **Push subscription** apuntando a `https://<tu-host>/webhooks/gmail`:
   ```bash
   gcloud pubsub subscriptions create gmail-push-sub \
     --topic=gmail-push \
     --push-endpoint="https://<tu-host>/webhooks/gmail"
   ```
   En producción, protegé este endpoint requiriendo un token OIDC en la
   subscription (`--push-auth-service-account`) — spec §44. El handler en
   `apps/api/src/routes/webhooks/gmail.ts` asume que esa verificación ya pasó
   antes de llegar a la app (reverse proxy / Cloud Run IAM), y solo hace
   dedupe + enqueue.

## Onboarding de un mailbox

```bash
curl -X POST localhost:8080/mailboxes \
  -H 'Content-Type: application/json' \
  -d '{"emailAddress": "soporte@empresa.com", "chatwootInboxId": 17}'
# -> { id: "<mailboxId>", status: "pending", ... }

open "http://localhost:8080/mailboxes/<mailboxId>/oauth/start"
# completar el consent de Google -> registra el refresh token + watch() automáticamente
```

El inbox de Chatwoot (`chatwootInboxId`) debe existir de antemano y ser de tipo **API**
(no Email nativo) — el bridge es quien controla la ingesta, spec §2.

## Chatwoot — webhook

En Chatwoot: Settings → Integrations → Webhooks → Add new webhook.
- URL: `https://<tu-host>/webhooks/chatwoot`
- Eventos: `Message Created`

Chatwoot devuelve un `secret` al crear el webhook (también visible reabriendo la
integración) — ese es el valor que va en `CHATWOOT_WEBHOOK_SECRET`. Chatwoot firma cada
POST con ese secreto (HMAC-SHA256, headers `X-Chatwoot-Signature`/`X-Chatwoot-Timestamp`);
el handler en `apps/api/src/routes/webhooks/chatwoot.ts` lo verifica contra el body crudo
antes de procesar nada.

⚠️ **Registrar UN SOLO webhook apuntando acá** — a nivel de cuenta (Settings →
Integrations → Webhooks), no también a nivel de inbox. Chatwoot tiene un bug conocido
([chatwoot#11901](https://github.com/chatwoot/chatwoot/issues/11901)) de `message_created`
duplicado cuando hay dos webhooks activos o los mensajes llegan muy rápido — nuestro
`sync_events` (dedupe por id de mensaje, spec §14) lo absorbe, pero no hace falta invitarlo.

⚠️ **`content_attributes.in_reply_to_external_id` está roto en Chatwoot**
([chatwoot#10859](https://github.com/chatwoot/chatwoot/issues/10859), sin fix a la fecha) —
por eso el threading visual dentro de una conversación usa `in_reply_to` con el id INTERNO
del mensaje anterior de Chatwoot (`messages.chatwoot_message_id` en nuestra tabla), no un id
externo. Ver `apps/api/src/queues/workers/process-gmail-history.ts`.

## Comandos

```bash
npm run dev          # proceso HTTP, con watch
npm run dev:worker    # proceso de jobs, con watch
npm run build         # build de todos los workspaces
npm run migrate        # aplica migraciones SQL pendientes (packages/database/migrations)
npm run typecheck      # tsc --build sobre todo el repo
npm test               # pruebas (ejecuta antes `npm run build`)
```

## Qué NO cubre todavía (Fase 2, ver spec.md §23+)

read/unread, archive, delete, spam, labels, reconciliation worker, DLQ admin UI,
Microsoft Graph / IMAP adapters, multi-tenant.

## Licencia

MIT. Ver [LICENSE](LICENSE).
