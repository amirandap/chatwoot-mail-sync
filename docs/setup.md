# Configuración inicial

[← Back to the README](../README.md)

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
