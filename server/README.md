# Palace Sync Server

Single-user, self-hosted change relay. FastAPI + SQLite. Clients do Last-Write-Wins on `updated_at` locally; the server just stores and relays changes.

## Deploy from the app

Palace → ⚙ Settings → **Server Deploy**: enter the VPS SSH host/user/port/key, then **Deploy**. Palace uses your local OpenSSH `ssh`/`scp` (key auth only, no password prompts) to copy these files to the deploy directory (default `/opt/palace-sync`), writes a `.env`, and runs `docker compose up -d --build`. On success it fills in Sync Server → URL and auth token. The host needs Docker with the compose plugin (`apt-get install -y docker.io docker-compose-plugin`).

By default the port is bound to `127.0.0.1` on the host. Reach it through an SSH tunnel:

```sh
ssh -N -L 8080:127.0.0.1:8080 user@your-vps     # then Server URL = http://127.0.0.1:8080
```

or put a TLS reverse proxy (Caddy/nginx) in front of it. **Expose the port publicly (plain HTTP)** binds `0.0.0.0`. Without TLS the token and your data cross the network in clear text, so use it only on a trusted network.

## Run manually

```sh
cp .env.example .env            # set SYNC_SECRET_KEY
docker compose up -d --build
curl http://localhost:8787/api/v1/health    # {"status":"ok"}
```

Without Docker: `pip install -r requirements.txt && SYNC_SECRET_KEY=... python main.py`.

Env:
- `SERVER_PORT` (8787)
- `SYNC_SECRET_KEY` (required; the server refuses to start without it)
- `DATABASE_URL` (`sqlite:////data/palace-sync.db`, path inside the container)
- `BIND_ADDR` (`127.0.0.1`; `0.0.0.0` for LAN access)
- `DATA_DIR` (named volume by default; e.g. `./data` for a host directory owned by uid 10001)

In Palace: Settings → Sync Server → server URL + the same token → enable.

## API (Bearer token on everything except health)

- `POST /api/v1/sync/push`: `{client_id, changes:[{entity, entity_id, operation, payload, timestamp}]}` → `{accepted}`
- `GET /api/v1/sync/pull?client_id=…&since=…` → `{changes:[…, received_at], server_time}`. Excludes the caller's own changes. `since` is the `server_time` from the previous pull: a server-assigned, strictly increasing receive timestamp, not the client's clock.
- `GET /api/v1/health` → `{"status":"ok"}`

CORS is open (`*`) because auth is a bearer token, not cookies.

Test: `python test_sync.py` (needs `httpx`).
