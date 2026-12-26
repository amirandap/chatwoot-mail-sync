# Chatwoot Mail Sync
## Especificación técnica — Gmail ↔ Chatwoot en dos fases

## 1. Objetivo

Construir un servicio open-source que permita que **Gmail y Chatwoot funcionen como dos vistas del mismo buzón**, evitando que Chatwoot sea únicamente un importador IMAP.

El sistema debe permitir que un usuario pueda responder una conversación desde:

- Gmail web
- Apple Mail u otro cliente conectado a Gmail
- Chatwoot

y que el hilo permanezca sincronizado en ambos lados.

La implementación se divide en dos fases:

1. **MVP — sincronización bidireccional de mensajes**
2. **Avanzado — sincronización de estados, labels, archivado, borrado, multi-provider y resiliencia operacional**

---

# 2. Principios de diseño

1. **Gmail API primero**
   - No usar IMAP como mecanismo principal para Gmail.
   - Utilizar Gmail API + `historyId` + Pub/Sub para cambios incrementales.

2. **Chatwoot como sistema operacional**
   - Chatwoot mantiene asignaciones, agentes, automatizaciones y workflow de soporte.
   - Gmail sigue siendo un cliente válido para enviar y recibir correo.

3. **No duplicar mensajes**
   - Todo mensaje debe tener identificadores persistentes.
   - La sincronización debe ser idempotente.

4. **Evitar loops**
   - Un mensaje creado por el bridge no debe volver a replicarse indefinidamente.

5. **Preservar threading**
   - El RFC `Message-ID`, `In-Reply-To`, `References` y `gmail_thread_id` deben mantenerse.

6. **Provider adapters**
   - El core debe estar desacoplado del proveedor.
   - Gmail es el primer adapter.
   - Microsoft Graph e IMAP pueden añadirse posteriormente.

---

# 3. Arquitectura general

```text
                     ┌─────────────────────┐
                     │        Gmail        │
                     │                     │
                     │ Inbox / Sent        │
                     │ Threads / Labels    │
                     └──────────┬──────────┘
                                │
                     Gmail API + Pub/Sub
                       Gmail History API
                                │
                                ▼
                     ┌─────────────────────┐
                     │   Mail Sync Bridge  │
                     │                     │
                     │ Identity mapping    │
                     │ Deduplication       │
                     │ Thread mapping      │
                     │ Loop prevention     │
                     │ Event processing    │
                     └──────────┬──────────┘
                                │
                     Chatwoot API/Webhooks
                                │
                                ▼
                     ┌─────────────────────┐
                     │      Chatwoot       │
                     │                     │
                     │ Conversations       │
                     │ Messages            │
                     │ Agents / Automation │
                     └─────────────────────┘
```

---

# 4. Stack recomendado

## Backend

Recomendado:

- **Node.js 22+**
- **TypeScript**
- **NestJS** o Fastify
- PostgreSQL
- Redis
- BullMQ para jobs

Alternativa más liviana:

- Fastify
- TypeScript
- PostgreSQL
- Redis
- BullMQ

## Infraestructura

- Docker
- Docker Compose para desarrollo
- PostgreSQL
- Redis
- Cloud Run / Fly.io / Railway / ECS / Kubernetes para producción

## APIs

- Gmail API
- Google Pub/Sub
- Chatwoot REST API
- Chatwoot Webhooks

---

# 5. Modelo de datos base

## `mailboxes`

```sql
id
provider
external_account_id
email_address
chatwoot_account_id
chatwoot_inbox_id
gmail_history_id
status
created_at
updated_at
```

Ejemplo:

```text
provider = gmail
external_account_id = Google user ID
email_address = soporte@empresa.com
chatwoot_inbox_id = 17
```

---

## `threads`

```sql
id
mailbox_id
provider_thread_id
chatwoot_conversation_id
first_message_id
created_at
updated_at
```

Para Gmail:

```text
provider_thread_id = gmail_thread_id
```

---

## `messages`

```sql
id
mailbox_id
thread_id

provider_message_id
provider_thread_id

rfc_message_id
in_reply_to
references_header

chatwoot_message_id

direction
origin
sync_status

sent_at
created_at
updated_at
```

### `direction`

```text
inbound
outbound
```

### `origin`

```text
gmail
chatwoot
bridge
```

---

## `sync_events`

```sql
id
mailbox_id
provider
event_type
external_event_id
payload_hash
status
attempts
last_error
created_at
processed_at
```

Sirve para:

- idempotencia
- retries
- auditoría
- debugging

---

# FASE 1 — MVP

# 6. Objetivo del MVP

El MVP debe resolver solamente el problema más importante:

> Una conversación puede ser respondida desde Gmail o desde Chatwoot y ambos sistemas muestran los mismos mensajes.

No sincronizar inicialmente:

- read/unread
- archive
- delete
- spam
- labels
- folders
- stars
- Chatwoot status
- Chatwoot assignment

---

# 7. Alcance del MVP

## Gmail → Chatwoot

### Email entrante

Cuando Gmail recibe:

```text
cliente@example.com
    ↓
support@empresa.com
```

debe aparecer en Chatwoot.

Si no existe conversación:

```text
crear conversation
crear message
guardar mapping
```

Si ya existe el hilo:

```text
agregar message a conversation existente
```

---

## Gmail Sent → Chatwoot

Si un agente responde directamente desde Gmail:

```text
support@empresa.com
    ↓
cliente@example.com
```

el mensaje debe aparecer como mensaje saliente dentro de la conversación de Chatwoot.

Este es uno de los requerimientos principales del proyecto.

---

## Chatwoot → Gmail

Si un agente responde desde Chatwoot:

```text
Chatwoot reply
    ↓
Bridge
    ↓
Gmail API
    ↓
cliente
```

el mensaje debe aparecer también en:

```text
Gmail → Sent
```

y formar parte del mismo Gmail thread.

---

# 8. Gmail ingestion

No usar polling completo del buzón.

Utilizar:

```text
Gmail watch()
    ↓
Google Pub/Sub
    ↓
Bridge webhook
    ↓
history.list()
```

---

## Flujo

```text
Gmail
  │
  │ mailbox changed
  ▼
Pub/Sub
  │
  ▼
POST /webhooks/gmail
  │
  ▼
queue job
  │
  ▼
gmail.users.history.list()
  │
  ▼
fetch changed messages
```

---

# 9. Gmail History cursor

Guardar:

```text
gmail_history_id
```

en cada mailbox.

Algoritmo:

```text
event arrives
    ↓
read previous history_id
    ↓
history.list(startHistoryId)
    ↓
process deltas
    ↓
persist latest historyId
```

Debe existir recovery si Google devuelve:

```text
404 historyId too old
```

En ese caso:

1. hacer re-sync limitado
2. recuperar mensajes recientes
3. establecer nuevo cursor
4. continuar

---

# 10. Thread matching

Orden recomendado para encontrar una conversación:

## Nivel 1

```text
gmail_thread_id
```

Buscar:

```text
threads.provider_thread_id
```

---

## Nivel 2

Si no existe mapping:

buscar por:

```text
In-Reply-To
```

contra:

```text
messages.rfc_message_id
```

---

## Nivel 3

Buscar dentro de:

```text
References
```

---

## Nivel 4

Fallback:

```text
subject + participants + time window
```

Este fallback debe usarse solamente cuando no exista metadata confiable.

---

# 11. RFC headers

Preservar siempre:

```text
Message-ID
In-Reply-To
References
From
To
Cc
Date
Subject
```

Para respuestas desde Chatwoot:

```text
In-Reply-To: <original-message-id>
References: <previous-message-ids>
```

Esto permite que:

- Gmail
- Apple Mail
- Outlook
- Thunderbird

mantengan el hilo correctamente.

---

# 12. Chatwoot ingestion

Configurar webhooks para:

```text
message_created
conversation_created
```

Opcional durante MVP:

```text
conversation_updated
```

---

## Webhook principal

```text
POST /webhooks/chatwoot
```

Flujo:

```text
Chatwoot
   ↓
message_created
   ↓
Bridge
   ↓
check origin
   ↓
if outgoing message:
   send Gmail message
```

---

# 13. Prevención de loops

Problema:

```text
Chatwoot
   ↓
Bridge
   ↓
Gmail
   ↓
Pub/Sub
   ↓
Bridge
   ↓
Chatwoot
```

Sin control se duplicaría el mensaje.

---

## Estrategia

Cada mensaje enviado por el bridge debe quedar registrado antes de enviarse.

Ejemplo:

```text
origin = chatwoot
chatwoot_message_id = 991
provider_message_id = NULL
sync_status = sending
```

Después Gmail responde:

```text
provider_message_id = 18c...
sync_status = synced
```

Cuando Gmail Pub/Sub vuelva a reportar el mensaje:

buscar por:

```text
provider_message_id
```

o:

```text
rfc_message_id
```

y omitir su recreación.

---

# 14. Idempotencia

Cada evento debe poder ejecutarse múltiples veces sin duplicar datos.

Ejemplo de key:

```text
gmail:{mailbox_id}:{gmail_message_id}
```

y:

```text
chatwoot:{account_id}:{message_id}
```

Guardar en:

```text
sync_events.external_event_id
```

con constraint UNIQUE.

---

# 15. Endpoint internos MVP

```text
GET /health

POST /webhooks/gmail
POST /webhooks/chatwoot

GET /mailboxes
POST /mailboxes

POST /mailboxes/:id/watch
POST /mailboxes/:id/resync

GET /threads/:id
GET /messages/:id
```

---

# 16. Jobs MVP

BullMQ queues:

```text
gmail-events
chatwoot-events
outbound-email
sync-recovery
```

Jobs recomendados:

```text
processGmailHistory
processGmailMessage
processChatwootMessage
sendGmailMessage
recoverMailboxCursor
```

---

# 17. Attachments

El MVP debe soportar attachments básicos.

## Gmail → Chatwoot

```text
Gmail attachment
    ↓
download
    ↓
upload to Chatwoot message
```

## Chatwoot → Gmail

```text
Chatwoot attachment
    ↓
download
    ↓
MIME encode
    ↓
Gmail send
```

---

# 18. HTML y texto

Guardar/procesar:

```text
text/plain
text/html
```

Prioridad:

1. HTML si existe
2. plaintext fallback

Sanitizar HTML antes de procesarlo.

No modificar innecesariamente firmas existentes.

---

# 19. Gmail authentication

Utilizar OAuth 2.0.

Scopes mínimos a evaluar:

```text
gmail.readonly
gmail.send
gmail.modify
```

Para el MVP ideal:

```text
gmail.modify
gmail.send
```

Tokens:

- cifrados at-rest
- nunca imprimir refresh tokens en logs
- rotación de secretos

---

# 20. Configuración Chatwoot

Variables:

```env
CHATWOOT_BASE_URL=
CHATWOOT_ACCOUNT_ID=
CHATWOOT_API_TOKEN=
CHATWOOT_WEBHOOK_SECRET=
```

Por mailbox:

```text
chatwoot_inbox_id
gmail_account
```

---

# 21. Criterios de aceptación — MVP

El MVP está completo cuando:

### Test 1

```text
Cliente → Gmail
```

Resultado:

```text
aparece en Chatwoot
```

sin duplicados.

---

### Test 2

```text
Responder desde Gmail
```

Resultado:

```text
mensaje aparece en Chatwoot
```

en la conversación existente.

---

### Test 3

```text
Responder desde Chatwoot
```

Resultado:

```text
cliente recibe email
```

y el mensaje aparece en:

```text
Gmail → Sent
```

---

### Test 4

Cliente responde al email anterior.

Resultado:

```text
mismo Gmail thread
mismo Chatwoot conversation
```

---

### Test 5

Pub/Sub entrega el mismo evento 5 veces.

Resultado:

```text
1 mensaje
```

---

### Test 6

Webhook Chatwoot se repite.

Resultado:

```text
1 email enviado
```

---

### Test 7

Restart del bridge durante procesamiento.

Resultado:

```text
no pérdida
no duplicación
```

---

# 22. Entregable Fase 1

```text
chatwoot-mail-sync/
├── apps/
│   └── api/
│
├── packages/
│   ├── core/
│   ├── gmail/
│   ├── chatwoot/
│   └── database/
│
├── migrations/
├── docker/
├── docs/
├── tests/
├── docker-compose.yml
├── .env.example
└── README.md
```

---

# FASE 2 — AVANZADO

# 23. Objetivo

Convertir el MVP en una verdadera capa de sincronización de mailbox.

Además de mensajes:

```text
read/unread
archive
delete
spam
labels
threads
multi-provider
reconciliation
observability
```

---

# 24. Sync read/unread

## Gmail → Chatwoot

Mapeo propuesto:

```text
Gmail UNREAD
    ↔
Chatwoot unread
```

Antes de implementar, verificar cómo Chatwoot representa exactamente unread state por conversation/contact/inbox.

---

## Chatwoot → Gmail

Cuando una conversación sea marcada como leída:

```text
remove Gmail UNREAD label
```

Esto debe ser configurable.

Config:

```yaml
sync:
  read_state: true
```

---

# 25. Archive

No mapear automáticamente:

```text
Chatwoot resolved
=
Gmail archive
```

por defecto.

Son conceptos diferentes.

Hacerlo configurable.

Ejemplo:

```yaml
mappings:
  chatwoot_resolved:
    gmail_action: archive
```

---

# 26. Delete

Tres modos posibles:

```text
none
soft
mirror
```

### `none`

No sincronizar borrado.

### `soft`

Chatwoot delete:

```text
archive Gmail
```

### `mirror`

Chatwoot delete:

```text
trash Gmail message/thread
```

Nunca usar `mirror` por defecto.

---

# 27. Spam

Mapear:

```text
Gmail SPAM
```

a:

```text
Chatwoot label: spam
```

Opcionalmente cerrar conversación.

Configurable:

```yaml
gmail:
  spam:
    add_chatwoot_label: true
    resolve_conversation: false
```

---

# 28. Labels

Agregar tabla:

```sql
label_mappings
```

Campos:

```text
mailbox_id
provider_label_id
provider_label_name
chatwoot_label
direction
enabled
```

Ejemplo:

```text
Gmail: VIP
↔
Chatwoot: vip
```

---

# 29. Chatwoot status mappings

Configurable:

```yaml
status_mapping:

  open:
    gmail:
      add_labels:
        - INBOX

  resolved:
    gmail:
      remove_labels:
        - INBOX

  pending:
    gmail:
      add_labels:
        - pending
```

Nunca asumir estas equivalencias globalmente.

---

# 30. Multi-folder / multi-label

El advanced version debe entender:

```text
INBOX
SENT
TRASH
SPAM
DRAFT
CUSTOM LABELS
```

Para Gmail usar labels, no intentar convertir el modelo internamente en carpetas IMAP.

---

# 31. Reconciliation worker

Aunque Pub/Sub funcione, debe existir un proceso periódico de reconciliación.

Ejemplo:

```text
cada 15 minutos
```

verificar:

```text
latest Gmail messages
vs
mapped messages
```

Objetivo:

- recuperar eventos perdidos
- detectar inconsistencias
- reparar mappings

---

# 32. Dead Letter Queue

Después de N retries:

```text
event → DLQ
```

Guardar:

```text
event
error
stack trace
attempt count
mailbox
timestamp
```

Admin debe poder ejecutar:

```text
retry
discard
inspect
```

---

# 33. Conflict resolution

Ejemplo:

```text
Gmail marks unread
Chatwoot marks read
```

casi simultáneamente.

Definir strategy:

```text
last_write_wins
```

usando timestamps normalizados.

Para operaciones destructivas:

```text
manual / conservative
```

---

# 34. Sync metadata

Agregar:

```sql
sync_state
```

```text
entity_type
entity_id
provider
remote_version
local_version
last_synced_at
last_remote_update
last_local_update
```

---

# 35. Multi-provider architecture

Core:

```text
MailProvider
```

Interface conceptual:

```ts
interface MailProvider {
  getMessage(id: string): Promise<MailMessage>

  getThread(id: string): Promise<MailThread>

  sendMessage(input: SendMessageInput): Promise<SendResult>

  getChanges(cursor: string): Promise<ChangeSet>

  markRead(id: string): Promise<void>

  markUnread(id: string): Promise<void>

  archive(id: string): Promise<void>

  trash(id: string): Promise<void>

  updateLabels(
    id: string,
    labels: string[]
  ): Promise<void>
}
```

---

# 36. Providers futuros

## Gmail

```text
Gmail API
Pub/Sub
History API
```

## Microsoft 365

```text
Microsoft Graph
Subscriptions
Delta Query
```

## Generic IMAP

```text
IMAP IDLE
UID
UIDVALIDITY
MODSEQ
CONDSTORE
QRESYNC
```

SMTP para envío.

---

# 37. IMAP adapter

No implementar en MVP.

Advanced:

```text
IMAP IDLE
```

y mantener:

```text
folder
UID
UIDVALIDITY
MODSEQ
flags
```

Nunca usar número secuencial como identificador persistente.

---

# 38. Microsoft Graph adapter

Arquitectura:

```text
Graph subscription
       ↓
Webhook
       ↓
Delta query
       ↓
Mail Sync Core
```

Guardar:

```text
deltaLink
```

equivalente conceptual del:

```text
gmail_history_id
```

---

# 39. Admin UI

Fase avanzada.

Dashboard:

```text
Mailboxes
Threads
Sync status
Errors
Queue
Mappings
Providers
```

---

## Mailbox view

Mostrar:

```text
Email
Provider
Chatwoot inbox
Last event
Last sync
History cursor
Queue depth
Errors
Status
```

Botones:

```text
Reconnect
Resync
Pause
Resume
Test
```

---

# 40. Thread inspector

Pantalla:

```text
Gmail thread ID
Chatwoot conversation ID
```

timeline:

```text
Gmail inbound
Chatwoot created
Chatwoot reply
Gmail sent
Gmail reply
Chatwoot synced
```

Muy útil para debugging.

---

# 41. Observabilidad

## Logs estructurados

JSON:

```json
{
  "mailbox_id": "mb_123",
  "provider": "gmail",
  "gmail_message_id": "18ab",
  "chatwoot_message_id": 991,
  "event": "message_synced"
}
```

---

## Métricas

Prometheus:

```text
sync_events_total
sync_errors_total
sync_latency_seconds
queue_depth
gmail_api_requests_total
chatwoot_api_requests_total
duplicate_events_total
reconciliation_repairs_total
```

---

# 42. Alertas

Alertar si:

```text
mailbox no sincroniza > 10 minutos
```

o:

```text
DLQ > 0
```

o:

```text
OAuth refresh falla
```

o:

```text
Gmail watch expira
```

---

# 43. Gmail watch renewal

Los watches de Gmail expiran.

Crear job periódico:

```text
renewGmailWatch
```

Guardar:

```text
watch_expiration
```

y renovarlo antes del vencimiento.

---

# 44. Seguridad

## Secrets

Nunca guardar plaintext:

```text
OAuth refresh tokens
Chatwoot tokens
Webhook secrets
```

Cifrar usando:

```text
KMS
Vault
SOPS
application-level encryption
```

---

## Webhooks

Validar:

```text
Google Pub/Sub authenticity
Chatwoot webhook secret
```

Aplicar:

```text
rate limiting
replay protection
```

---

# 45. Multi-tenant

Agregar:

```sql
organizations
```

Relaciones:

```text
organization
  └── mailboxes
        └── threads
              └── messages
```

Todas las queries deben incluir:

```text
organization_id
```

---

# 46. Permission model

Roles:

```text
owner
admin
operator
viewer
```

Solo:

```text
owner/admin
```

pueden conectar OAuth.

---

# 47. Data retention

Configurable:

```yaml
retention:
  raw_payload_days: 30
  event_logs_days: 90
```

No almacenar cuerpos completos innecesariamente si Chatwoot y Gmail ya son sistemas de registro.

---

# 48. Rate limiting

Implementar throttling por provider.

Gmail:

```text
provider-level queue
```

Chatwoot:

```text
account-level queue
```

Utilizar exponential backoff:

```text
1s
5s
30s
2m
10m
```

con jitter.

---

# 49. Retry policy

Errores retryable:

```text
429
5xx
network timeout
temporary OAuth failures
```

No retryable:

```text
invalid recipient
deleted mailbox
permission revoked
invalid mapping
```

---

# 50. Testing

## Unit tests

```text
thread matching
deduplication
RFC headers
loop prevention
label mapping
conflict resolution
```

---

## Integration tests

Mock:

```text
Gmail API
Chatwoot API
Pub/Sub
```

---

## End-to-end

Entorno real:

```text
test Gmail account
test Chatwoot inbox
```

Tests obligatorios:

```text
incoming email
Gmail reply
Chatwoot reply
attachment
multiple recipients
CC
HTML email
duplicate webhook
restart
expired cursor
```

---

# 51. Edge cases

Implementar explícitamente:

```text
same subject, unrelated thread
```

```text
missing Message-ID
```

```text
mailing list
```

```text
BCC
```

```text
reply-all
```

```text
forward
```

```text
auto-reply
```

```text
delivery status notification
```

```text
bounce
```

```text
out-of-office
```

---

# 52. Auto-generated emails

Detectar headers:

```text
Auto-Submitted
Precedence
X-Auto-Response-Suppress
```

Evitar loops con:

```text
vacation responders
ticket systems
other autoresponders
```

---

# 53. Reply handling

Construir correctamente:

```text
To
Cc
Reply-To
```

No asumir:

```text
reply target = From
```

si existe:

```text
Reply-To
```

---

# 54. HTML signatures

No intentar interpretar firmas en MVP.

Advanced opcional:

```text
strip quoted history
signature detection
```

solo para UX.

Preservar MIME original cuando sea posible.

---

# 55. Message normalization

Objeto interno:

```ts
type NormalizedMessage = {
  provider: string
  providerMessageId: string
  providerThreadId?: string

  rfcMessageId?: string
  inReplyTo?: string
  references: string[]

  from: MailAddress[]
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]

  subject: string

  text?: string
  html?: string

  attachments: Attachment[]

  sentAt: Date

  direction: 'inbound' | 'outbound'
}
```

Este objeto debe ser independiente de Gmail o Chatwoot.

---

# 56. Repository architecture avanzada

```text
chatwoot-mail-sync/

├── apps/
│   ├── api/
│   ├── worker/
│   └── admin/
│
├── packages/
│   ├── core/
│   │   ├── mail/
│   │   ├── threading/
│   │   ├── dedupe/
│   │   └── sync/
│   │
│   ├── providers/
│   │   ├── gmail/
│   │   ├── microsoft/
│   │   └── imap/
│   │
│   ├── chatwoot/
│   │
│   ├── database/
│   │
│   ├── queue/
│   │
│   └── observability/
│
├── migrations/
├── tests/
├── docs/
├── docker/
│
├── docker-compose.yml
├── .env.example
├── README.md
└── LICENSE
```

---

# 57. Roadmap sugerido

## Phase 1A

```text
Gmail OAuth
Gmail ingestion
Chatwoot inbound message creation
thread mapping
```

## Phase 1B

```text
Chatwoot outgoing
Gmail send
Sent synchronization
```

## Phase 1C

```text
Gmail reply ingestion
attachments
idempotency
retries
```

## Phase 1D

```text
production hardening
Docker
metrics
health checks
```

---

## Phase 2A

```text
read/unread
archive
labels
spam
```

## Phase 2B

```text
reconciliation
conflict resolution
DLQ
admin UI
```

## Phase 2C

```text
Microsoft Graph
```

## Phase 2D

```text
IMAP/SMTP adapter
```

---

# 58. Definition of Done — Fase 1

La Fase 1 se considera terminada cuando un usuario puede trabajar indistintamente desde Gmail o Chatwoot durante varios días sin:

```text
mensajes faltantes
duplicados
threads partidos
loops
respuestas fuera del hilo
```

y todas las operaciones básicas sobreviven:

```text
restarts
duplicate events
temporary API failures
```

---

# 59. Definition of Done — Fase 2

La Fase 2 se considera terminada cuando:

- los mensajes están sincronizados bidireccionalmente
- read/unread puede sincronizarse
- archive puede mapearse
- labels pueden mapearse
- spam puede reflejarse
- delete tiene política configurable
- existe reconciliación automática
- existe DLQ
- existe observabilidad
- múltiples mailboxes funcionan
- el core soporta múltiples proveedores
- Gmail y Microsoft Graph pueden operar como adapters independientes
- existe una interfaz clara para IMAP

---

# 60. Regla crítica para Claude Code

Antes de implementar cualquier feature, preservar estas invariantes:

```text
1 email = 1 provider_message_id
1 email = máximo 1 chatwoot_message_id
1 provider_thread_id = máximo 1 chatwoot_conversation_id
```

y:

```text
todos los webhooks son repetibles
todos los jobs son idempotentes
ningún evento puede crear loops
```

---

# 61. Prioridad de implementación

No comenzar por:

```text
labels
archive
delete
admin UI
IMAP
```

Primero demostrar:

```text
Gmail incoming
        ↓
Chatwoot

Gmail outgoing
        ↓
Chatwoot

Chatwoot outgoing
        ↓
Gmail Sent

customer reply
        ↓
same Gmail thread
        ↓
same Chatwoot conversation
```

Cuando ese circuito sea estable, avanzar a Phase 2.

---

# 62. Resultado esperado

El producto final debe convertir:

```text
Gmail + Chatwoot
```

de dos sistemas desconectados a:

```text
       Shared Mailbox State
              │
       ┌──────┴──────┐
       ▼             ▼
     Gmail        Chatwoot
```

permitiendo que agentes, automatizaciones y usuarios trabajen desde cualquiera de los dos lados sin perder el historial de la conversación.
