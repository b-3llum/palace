# Palace Sync Server

Single-user, self-hosted change relay. FastAPI + SQLite. Clients do Last-Write-Wins on `updated_at` locally; the server just stores and relays changes.

## Run

```sh
cp .env.example .env            # set SYNC_SECRET_KEY
docker compose up -d --build
curl http://localhost:8787/api/v1/health    # {"status":"ok"}
```

Without Docker: `pip install -r requirements.txt && SYNC_SECRET_KEY=... python main.py`.

Env: `SERVER_PORT` (8787), `SYNC_SECRET_KEY` (required — the server refuses to start without it), `DATABASE_URL` (`sqlite:////data/palace-sync.db`).

In Palace: Settings → Sync → server URL + the same token → enable.

## API (Bearer token on everything except health)

- `POST /api/v1/sync/push` — `{client_id, changes:[{entity, entity_id, operation, payload, timestamp}]}` → `{accepted}`
- `GET /api/v1/sync/pull?client_id=…&since=…` → `{changes:[…, received_at], server_time}`; excludes the caller's own changes. `since` is the `server_time` from the previous pull (a server-assigned, strictly increasing receive timestamp — not the client's clock).
- `GET /api/v1/health` → `{"status":"ok"}`

CORS is open (`*`) because auth is a bearer token, not cookies. Put it behind TLS (e.g. a reverse proxy or Tailscale) if it leaves your LAN.

Test: `python test_sync.py` (needs `httpx`).
