"""Palace sync server — single-user, self-hosted change relay.

Clients push their local changes_log rows and pull rows written by other
clients. The server never interprets payloads; Last-Write-Wins reconciliation
happens on each client (src-tauri/src/sync.rs).

Pull cursor: every stored change gets a server-assigned, strictly increasing
`received_at` timestamp (assigned under a lock, so it is monotonic even with
concurrent pushes). Clients pass it back as `since`, which makes pulls immune to
clock skew between devices.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

import aiosqlite
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

log = logging.getLogger("palace.sync")
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))

SECRET = os.environ.get("SYNC_SECRET_KEY", "").strip()
ENTITIES = {"goals", "milestones", "schedule_blocks", "block_links", "block_templates", "block_tags"}


def db_path_from_env() -> Path:
    url = os.environ.get("DATABASE_URL", "sqlite:///./data/palace-sync.db")
    for prefix in ("sqlite+aiosqlite:///", "sqlite:///"):
        if url.startswith(prefix):
            url = url[len(prefix):]
            break
    return Path(url)


DB_PATH = db_path_from_env()

SCHEMA = """
CREATE TABLE IF NOT EXISTS changes_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE','DELETE')),
  payload TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_changes_received ON changes_log(received_at);
CREATE INDEX IF NOT EXISTS idx_changes_client ON changes_log(client_id);
"""


class State:
    db: aiosqlite.Connection
    write_lock = asyncio.Lock()
    last_received: datetime | None = None


state = State()


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)


@asynccontextmanager
async def lifespan(_: FastAPI):
    if not SECRET:
        raise RuntimeError("SYNC_SECRET_KEY is not set; refusing to start an unauthenticated sync server")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    state.db = await aiosqlite.connect(DB_PATH)
    await state.db.execute("PRAGMA journal_mode=WAL")
    await state.db.executescript(SCHEMA)
    await state.db.commit()
    async with state.db.execute("SELECT MAX(received_at) FROM changes_log") as cur:
        row = await cur.fetchone()
    state.last_received = parse_iso(row[0]) if row and row[0] else None
    log.info("sync db at %s", DB_PATH.resolve())
    yield
    await state.db.close()


app = FastAPI(title="Palace Sync", version="1.0.0", lifespan=lifespan)

# The desktop webview (http://tauri.localhost on Windows, tauri://localhost elsewhere)
# calls this API directly. Auth is a bearer token, not cookies, so any origin is fine.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


def require_token(authorization: str = Header(default="")) -> None:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(token.strip(), SECRET):
        raise HTTPException(status_code=401, detail="invalid or missing bearer token")


class Change(BaseModel):
    entity: str
    entity_id: str = Field(min_length=1)
    operation: Literal["INSERT", "UPDATE", "DELETE"]
    payload: dict[str, Any] | str
    timestamp: str


class PushBody(BaseModel):
    client_id: str = Field(min_length=1)
    changes: list[Change]


def next_received_at() -> datetime:
    """Strictly increasing server timestamp (call while holding write_lock)."""
    now = datetime.now(timezone.utc)
    if state.last_received is not None and now <= state.last_received:
        now = state.last_received + timedelta(microseconds=1)
    state.last_received = now
    return now


@app.get("/api/v1/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/v1/sync/push", dependencies=[Depends(require_token)])
async def push(body: PushBody) -> dict[str, int]:
    for c in body.changes:
        if c.entity not in ENTITIES:
            raise HTTPException(status_code=422, detail=f"unknown entity '{c.entity}'")
    async with state.write_lock:
        received_at = iso(next_received_at())
        rows = [
            (
                body.client_id,
                c.entity,
                c.entity_id,
                c.operation,
                c.payload if isinstance(c.payload, str) else json.dumps(c.payload, separators=(",", ":")),
                c.timestamp,
                received_at,
            )
            for c in body.changes
        ]
        await state.db.executemany(
            "INSERT INTO changes_log (client_id, entity, entity_id, operation, payload, timestamp, received_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        await state.db.commit()
    log.info("accepted %d changes from %s", len(rows), body.client_id)
    return {"accepted": len(rows)}


@app.get("/api/v1/sync/pull", dependencies=[Depends(require_token)])
async def pull(
    client_id: str = Query(min_length=1),
    since: str | None = Query(default=None, description="received_at cursor from a previous pull"),
) -> dict[str, Any]:
    if since:
        try:
            since = iso(parse_iso(since))
        except ValueError:
            raise HTTPException(status_code=422, detail="since must be an ISO 8601 timestamp")
    sql = (
        "SELECT entity, entity_id, operation, payload, timestamp, client_id, received_at"
        " FROM changes_log WHERE client_id != ?"
    )
    params: list[Any] = [client_id]
    if since:
        sql += " AND received_at > ?"
        params.append(since)
    sql += " ORDER BY received_at, seq"
    async with state.db.execute(sql, params) as cur:
        rows = await cur.fetchall()

    changes = []
    for entity, entity_id, operation, payload, ts, origin, received_at in rows:
        try:
            parsed: Any = json.loads(payload)
        except json.JSONDecodeError:
            parsed = payload
        changes.append(
            {
                "entity": entity,
                "entity_id": entity_id,
                "operation": operation,
                "payload": parsed,
                "timestamp": ts,
                "client_id": origin,
                "received_at": received_at,
            }
        )
    # Cursor = newest received_at returned (or the caller's own cursor if nothing new).
    server_time = changes[-1]["received_at"] if changes else since
    return {"changes": changes, "server_time": server_time}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("SERVER_PORT", "8787")))
