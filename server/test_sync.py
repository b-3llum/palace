"""Smoke tests for the sync server. Run: SYNC_SECRET_KEY=test pytest -q  (or python test_sync.py)."""

import os
import tempfile

os.environ.setdefault("SYNC_SECRET_KEY", "test-secret")
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(tempfile.mkdtemp(), "sync.db")

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402

AUTH = {"Authorization": f"Bearer {os.environ['SYNC_SECRET_KEY']}"}


def change(title: str, ts: str) -> dict:
    return {
        "entity": "goals",
        "entity_id": "g1",
        "operation": "UPDATE",
        "payload": {"id": "g1", "title": title, "updated_at": ts},
        "timestamp": ts,
    }


def test_roundtrip() -> None:
    with TestClient(main.app) as c:
        assert c.get("/api/v1/health").json() == {"status": "ok"}
        assert c.post("/api/v1/sync/push", json={"client_id": "a", "changes": []}).status_code == 401
        assert c.get("/api/v1/sync/pull?client_id=b", headers={"Authorization": "Bearer nope"}).status_code == 401

        r = c.post(
            "/api/v1/sync/push",
            headers=AUTH,
            json={"client_id": "a", "changes": [change("v1", "2026-01-01T00:00:01.000Z")]},
        )
        assert r.json() == {"accepted": 1}

        # Own changes are excluded; other clients see them.
        assert c.get("/api/v1/sync/pull?client_id=a", headers=AUTH).json()["changes"] == []
        body = c.get("/api/v1/sync/pull?client_id=b", headers=AUTH).json()
        assert [x["payload"]["title"] for x in body["changes"]] == ["v1"]
        cursor = body["server_time"]

        # Cursor only returns newer changes.
        c.post(
            "/api/v1/sync/push",
            headers=AUTH,
            json={"client_id": "a", "changes": [change("v2", "2026-01-01T00:00:02.000Z")]},
        )
        body2 = c.get("/api/v1/sync/pull", params={"client_id": "b", "since": cursor}, headers=AUTH).json()
        assert [x["payload"]["title"] for x in body2["changes"]] == ["v2"]
        assert body2["server_time"] > cursor

        empty = c.get("/api/v1/sync/pull", params={"client_id": "b", "since": body2["server_time"]}, headers=AUTH)
        assert empty.json() == {"changes": [], "server_time": body2["server_time"]}

        bad = c.post(
            "/api/v1/sync/push",
            headers=AUTH,
            json={"client_id": "a", "changes": [{**change("x", "t"), "entity": "users"}]},
        )
        assert bad.status_code == 422


if __name__ == "__main__":
    test_roundtrip()
    print("ok")
