# Shareable insight cards, the reader's bell, and colleagues' alerts by area.
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

TOC = [{"section": "GST", "items": [{"title": "E-way bills", "page": 1}]}, {"section": "Income tax", "items": [{"title": "TDS on rent", "page": 3}]}]


def setup(name):
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    import server
    server.db = mm.AsyncMongoMockClient()[name]
    run = asyncio.new_event_loop().run_until_complete
    d = server.db
    run(d.workspaces.insert_one({"id": "1", "name": "SDU", "slug": "sdu"}))
    run(d.users.insert_many([{"id": "u1", "email": "o@example.com", "name": "Owner"}, {"id": "u2", "email": "g@example.com", "name": "Gita"}]))
    run(d.members.insert_many([{"workspace_id": "1", "user_id": "u1", "role": "owner"}, {"workspace_id": "1", "user_id": "u2", "role": "member"}]))
    run(d.brands.insert_one({"owner_hash": "ws:1", "name": "Singhvi Dev & Unni LLP"}))
    run(d.libraries.insert_one({"id": "L1", "slug": "c", "title": "Monthly Communique", "owner_hash": "ws:1", "is_deleted": False, "created_at": "2026-01-01",
                                "items": [{"flipbook_id": "F12", "label": "December 2026", "date": "2026-12"}]}))
    run(d.flipbooks.insert_one({"id": "F12", "owner_hash": "ws:1", "toc": TOC, "page_count": 6, "is_deleted": False, "status": "ready", "created_at": server.now_iso()}))
    run(d.pagetext.insert_one({"flipbook_id": "F12", "page": 1, "text": "From 1 January 2027 every e-way bill carries a 14-digit number. " * 3}))
    run(d.subscribers.insert_one({"id": "s1", "library_id": "L1", "name": "Arjun", "email": "a@example.com", "created_at": "2026-12-01"}))
    return server, run


def test_share_card_is_neutral_and_kept():
    server, run = setup("share")
    from fastapi.testclient import TestClient
    calls = []

    async def fake(text, title, section, firm):
        calls.append(title)
        return {"headline": "E-way bills get a 14-digit number from January", "summary": "From 1 January 2027 every e-way bill carries a new 14-digit number.", "model": "x"}
    server.lens_mod.write_share = fake
    c = TestClient(server.app)
    q = {"flipbook_id": "F12", "page": 1, "title": "E-way bills", "section": "GST"}
    a = c.get("/api/public/libraries/c/share", params=q).json()
    assert a["headline"].startswith("E-way") and a["issue"] == "December 2026" and a["firm"] == "Singhvi Dev & Unni LLP"
    c.get("/api/public/libraries/c/share", params=q)
    assert calls == ["E-way bills"]  # written once, then kept
    assert c.get("/api/public/libraries/c/share", params={**q, "flipbook_id": "NOPE"}).status_code == 404
    assert server.lens_mod.neutral("New form from April") and not server.lens_mod.neutral("Your refunds change")


def test_reader_bell_and_team_alerts():
    server, run = setup("bell")
    from fastapi.testclient import TestClient
    c = TestClient(server.app)
    R = {"X-Reader": server.make_reader_token("s1", "L1")}
    n = c.get("/api/public/libraries/c/notices", headers=R).json()
    assert n["unread"] == 1 and n["items"][0]["kind"] == "issue"
    assert n["items"][0]["text"] == "The December 2026 edition of the Monthly Communique is now available"
    # a reader asks privately on a GST page and an Income tax page
    run(server.db.comments.insert_many([
        {"id": "c1", "library_id": "L1", "flipbook_id": "F12", "page": 1, "body": "Job work?", "audience": "firm", "status": "live", "parent": None,
         "author_kind": "reader", "author_name": "Arjun", "sid": "s1", "created_at": server.now_iso()},
        {"id": "c2", "library_id": "L1", "flipbook_id": "F12", "page": 3, "body": "Rent TDS?", "audience": "firm", "status": "live", "parent": None,
         "author_kind": "reader", "author_name": "Arjun", "sid": "s1", "created_at": server.now_iso()}]))
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    assert set(c.get("/api/team/areas", headers=G).json()["areas"]) == {"GST", "Income tax"}
    assert c.put("/api/team/u2/areas", headers=G, json={"areas": ["GST"]}).status_code == 200
    al = c.get("/api/team/alerts", headers=G).json()
    assert [x["id"] for x in al["items"]] == ["c1"] and al["items"][0]["area"] == "GST" and al["unread"] == 1
    assert c.put("/api/team/u1/areas", headers=G, json={"areas": []}).status_code == 403
    # a colleague replies: the alert clears, and the reader's bell shows the reply
    run(server.db.comments.insert_one({"id": "r1", "library_id": "L1", "flipbook_id": "F12", "page": 1, "body": "Yes, job work is covered.", "audience": "firm",
                                       "status": "live", "parent": "c1", "author_kind": "staff", "author_name": "Gita", "author_title": "Manager", "uid": "u2",
                                       "created_at": server.now_iso()}))
    al = c.get("/api/team/alerts", headers=G).json()
    assert [(x["id"], x["state"], x["past"], x["new"]) for x in al["items"]] == [("c1", "answered", True, False)] and al["unread"] == 0
    n = c.get("/api/public/libraries/c/notices", headers=R).json()
    assert n["unread"] == 2 and n["items"][0]["kind"] == "reply" and n["items"][0]["who"] == "Gita, Manager"
    c.post("/api/public/libraries/c/notices/seen", headers=R)
    assert c.get("/api/public/libraries/c/notices", headers=R).json()["unread"] == 0
