# Seguridad y reverse proxy

[← Back to the README](../README.md)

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
