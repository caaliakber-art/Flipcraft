# The insights page: per-issue read-through, the steps from opening to talking to the firm,
# what readers read and ask, and who to call next.
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

TOC = [{"section": "GST", "items": [{"title": "E-way bills", "page": 0}, {"title": "Refunds", "page": 2}]},
       {"section": "Income tax", "items": [{"title": "TDS on rent", "page": 4}]}]


def test_insights():
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    from fastapi.testclient import TestClient
    import server
    server.db = mm.AsyncMongoMockClient()["insights"]
    run = asyncio.new_event_loop().run_until_complete
    d = server.db
    run(d.libraries.insert_one({"id": "L1", "slug": "c", "title": "C", "owner_hash": "ws:1", "is_deleted": False, "created_at": "2026-01-01",
                                "items": [{"flipbook_id": "F12", "label": "December 2026", "date": "2026-12"},
                                          {"flipbook_id": "F11", "label": "November 2026", "date": "2026-11"}]}))
    for f in ("F11", "F12"):
        run(d.flipbooks.insert_one({"id": f, "toc": TOC, "page_count": 6, "is_deleted": False, "status": "ready"}))
    run(d.stats.insert_one({"flipbook_id": "F12", "views": 5, "pages": {"0": 4, "2": 3, "4": 1}, "regions": {"India": 5}, "channels": {"email": 4, "linkedin": 1}}))
    run(d.visitors.insert_many([{"flipbook_id": "F12", "visitor": "a", "pages": [0, 1, 2, 3, 4], "seconds": 120},
                                {"flipbook_id": "F12", "visitor": "b", "pages": [0], "seconds": 20},
                                {"flipbook_id": "F11", "visitor": "a", "pages": [0, 1], "seconds": 30}]))
    run(d.subscribers.insert_many([
        {"id": "s1", "library_id": "L1", "name": "Arjun", "industries": ["Mining and metals"], "password_hash": "x", "status": "new", "created_at": "2026-12-19", "interests": ["GST"]},
        {"id": "s2", "library_id": "L1", "name": "Priya", "industry": "Real estate and construction", "status": "contacted", "source": "ask", "created_at": "2026-10-01"},
    ]))
    run(d.readlog.insert_one({"library_id": "L1", "sid": "s1", "flipbook_id": "F12", "opens": 3, "pages": [0, 1], "last": "2026-12-20"}))
    now = server.now_iso()
    run(d.asks.insert_many([{"library_id": "L1", "sid": "s1", "question": "Is GSTAT live?", "covered": False, "created_at": now},
                            {"library_id": "L1", "question": "is gstat live?", "covered": False, "created_at": now},
                            {"library_id": "L1", "question": "TDS rate on rent", "covered": True, "created_at": now}]))
    server.app.dependency_overrides[server.require_manager] = lambda: "ws:1"
    try:
        r = TestClient(server.app).get("/api/libraries/L1/insights").json()
        dec = next(i for i in r["issues"] if i["flipbook_id"] == "F12")
        assert dec["readers"] == 2 and dec["readthrough"] == round(100 * (5 / 6 + 1 / 6) / 2) and dec["finished"] == 1
        assert r["kpis"]["readers_latest"] == 2 and r["kpis"]["readers_prev"] == 1 and r["kpis"]["registered"] == 1
        assert r["kpis"]["questions_30"] == 3
        assert [f["n"] for f in r["funnel"]] == [2, 1, 2, 1, 1, 1]
        assert r["sections"][0] == {"name": "GST", "n": 7}
        assert r["top_pages"][0]["title"] == "E-way bills"
        assert r["unanswered"][0]["times"] == 2  # the same question, asked twice, counted once
        assert [w["id"] for w in r["warm"]] == ["s1"]  # Priya was already contacted
        assert {"name": "Mining and metals", "n": 1} in r["industries"]
    finally:
        server.app.dependency_overrides.clear()
