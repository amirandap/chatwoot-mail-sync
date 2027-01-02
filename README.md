# chatwoot-mail-sync

**Answer your Gmail inbox from Chatwoot.** Gmail and Chatwoot become two views of the same mailbox, using the Gmail API and Pub/Sub (no IMAP polling).

Status: **Phase 1A**. New mail and replies work; see [what is not covered yet](#not-covered-yet). Full plan in [docs/spec.md](docs/spec.md) (Spanish).

```mermaid
flowchart LR
    G[Gmail] -- Pub/Sub push --> B[chatwoot-mail-sync]
    B -- new message --> C[Chatwoot inbox]
    C -- webhook: your reply --> B
    B -- same thread --> G
```

## What you get

- Every new email appears in a Chatwoot inbox, with its conversation.
- Replies written in Chatwoot go out through Gmail in the same thread.
- It catches up by itself after an outage, as long as Gmail still has the history.
- A mail imported from Gmail is never sent again.

## Getting started

You need Node 22+, PostgreSQL, Redis, a Chatwoot instance and a Google Cloud project.

1. [Set up Google Cloud, your mailbox and the Chatwoot webhook](docs/setup.md).
2. Start the service next to Chatwoot:

```bash
cp .env.example .env.local              # application settings
cp docker-compose.env.example .env      # ports, memory and Chatwoot network
docker compose run --rm api npm run migrate
docker compose up -d --build
```

3. [Put it behind your reverse proxy](docs/security.md).

> [!WARNING]
> The admin routes and the Gmail push endpoint have **no authentication**. Do not expose the service without the [reverse proxy rules](docs/security.md).

## Documentation (in Spanish)

| I want to | Read |
|---|---|
| Create the Google Cloud pieces and connect a mailbox | [docs/setup.md](docs/setup.md) |
| Expose it safely | [docs/security.md](docs/security.md) |
| Deploy next to Chatwoot, develop, run commands | [docs/development.md](docs/development.md) |

## Not covered yet

Read/unread, archive, delete, spam, labels, reconciliation worker, admin UI for failed jobs, Microsoft Graph and IMAP, multi-tenant.

## License

MIT. See [LICENSE](LICENSE).
