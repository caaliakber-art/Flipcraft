# A reader's own watchlist words: kept on their profile, found in the latest issues' text, suggested as they type.
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))


def setup(name):
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    import server
    server.db = mm.AsyncMongoMockClient()[name]
    server.search_cache.clear()
    run = asyncio.new_event_loop().run_until_complete
    d = server.db
    run(d.libraries.insert_one({"id": "L1", "slug": "w", "title": "Monthly Communique", "owner_hash": "ws:1", "is_deleted": False, "created_at": "2026-01-01",
                                "items": [{"flipbook_id": "F12", "label": "December 2026", "date": "2026-12"}, {"flipbook_id": "F11", "label": "November 2026", "date": "2026-11"}]}))
    for f in ("F12", "F11"):
        run(d.flipbooks.insert_one({"id": f, "owner_hash": "ws:1", "toc": [], "page_count": 4, "is_deleted": False, "status": "ready", "created_at": server.now_iso()}))
    run(d.pagetext.insert_many([
        {"flipbook_id": "F12", "page": 0, "text": "Contents: TDS on rent, SEZ"},
        {"flipbook_id": "F12", "page": 2, "text": "TDS  on rent above Rs 50,000 a month: Section 194IB now applies to more tenants. TDS returns change."},
        {"flipbook_id": "F11", "page": 1, "text": "Units in an SEZ get a new refund route. Section 194Q thresholds stay."},
    ]))
    run(d.subscribers.insert_one({"id": "s1", "library_id": "L1", "name": "Arjun", "email": "a@example.com", "created_at": "2026-12-01"}))
    return server, run


def test_watch_words_are_kept_and_found():
    server, run = setup("watch")
    from fastapi.testclient import TestClient
    c = TestClient(server.app)
    R = {"X-Reader": server.make_reader_token("s1", "L1", own=True)}
    p = c.put("/api/public/libraries/w/me", headers=R, json={"words": ["TDS on rent", " sez ", "tds on rent", "x", "a$b<c>", "one", "two", "three"]})
    assert p.status_code == 200, p.text
    assert p.json()["words"] == ["TDS on rent", "sez", "a b c", "one", "two"]  # cleaned, de-duplicated, at most five
    w = c.get("/api/public/libraries/w/watch", params={"words": "TDS on rent|sez|GSTR-9"}).json()
    by = {x["word"]: x for x in w["words"]}
    assert w["latest"] == "F12"
    assert [r["page"] for r in by["TDS on rent"]["results"]] == [2] and by["TDS on rent"]["latest"]  # spacing and case don't matter; contents page skipped
    assert by["sez"]["results"][0]["flipbook_id"] == "F11" and not by["sez"]["latest"]
    assert by["GSTR-9"]["results"] == []


def test_suggestions_come_from_the_issues():
    server, run = setup("suggest")
    from fastapi.testclient import TestClient
    c = TestClient(server.app)
    s = c.get("/api/public/libraries/w/watch/suggest", params={"q": "td"}).json()["suggestions"]
    assert "TDS" in s
    assert c.get("/api/public/libraries/w/watch/suggest", params={"q": "t"}).json()["suggestions"] == []
