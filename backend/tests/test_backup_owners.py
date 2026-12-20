# Before going wider: an owner can download a backup without secrets, make a second owner,
# and set the contact address readers see.
import asyncio
import io
import json
import os
import sys
import zipfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))


def test_backup_co_owner_contact():
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    from fastapi.testclient import TestClient
    import server
    server.db = mm.AsyncMongoMockClient()["backup"]
    run = asyncio.new_event_loop().run_until_complete
    d = server.db
    run(d.workspaces.insert_one({"id": "1", "name": "SDU", "slug": "sdu", "plan": "premium"}))
    run(d.users.insert_many([{"id": "u1", "email": "o@example.com", "name": "Owner", "password_hash": "h1"},
                             {"id": "u2", "email": "p@example.com", "name": "Partner", "password_hash": "h2"}]))
    run(d.members.insert_many([{"workspace_id": "1", "user_id": "u1", "role": "owner"}, {"workspace_id": "1", "user_id": "u2", "role": "member", "level": "partner"}]))
    run(d.libraries.insert_one({"id": "L1", "slug": "c", "title": "C", "created_at": "2026-01-01", "owner_hash": "ws:1", "is_deleted": False, "items": [{"flipbook_id": "F1", "title": "Dec", "label": "December 2026", "date": "2026-12"}]}))
    run(d.libraries.insert_one({"id": "L9", "slug": "other", "owner_hash": "ws:9", "is_deleted": False, "items": []}))
    run(d.flipbooks.insert_one({"id": "F1", "owner_hash": "ws:1", "is_deleted": False, "status": "ready", "title": "Dec", "page_count": 2, "pages": [], "thumbs": []}))
    run(d.subscribers.insert_many([{"id": "s1", "library_id": "L1", "email": "r@example.com", "password_hash": "secret"},
                                   {"id": "s9", "library_id": "L9", "email": "x@example.com"}]))
    run(d.readlog.insert_one({"sid": "s1", "flipbook_id": "F1", "opens": 2}))
    c = TestClient(server.app)
    owner = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    partner = {"Authorization": "Bearer " + server.make_token("u2", "1")}

    assert c.get("/api/backup", headers=partner).status_code == 403
    r = c.get("/api/backup", headers=owner)
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    z = zipfile.ZipFile(io.BytesIO(r.content))
    subs = json.loads(z.read("subscribers.json"))
    assert [s["id"] for s in subs] == ["s1"]  # only this firm's readers
    assert all("password_hash" not in s for s in subs)
    assert all("password_hash" not in u for u in json.loads(z.read("users.json")))
    assert json.loads(z.read("readlog.json"))[0]["opens"] == 2
    assert "README.txt" in z.namelist()

    # a second owner: the partner can then download a backup too, and can't be removed
    assert c.put("/api/team/u2", headers=owner, json={"owner": True}).status_code == 200
    assert c.get("/api/backup", headers=partner).status_code == 200
    assert c.delete("/api/team/u2", headers=owner).status_code == 404
    # any owner can step another owner down, but nobody can drop their own owner role,
    # so there is always at least one owner left
    assert c.put("/api/team/u1", headers=partner, json={"owner": False}).status_code == 200
    assert run(d.members.find_one({"user_id": "u1"}))["role"] == "member"
    c.put("/api/team/u2", headers=partner, json={"owner": False})
    assert run(d.members.find_one({"user_id": "u2"}))["role"] == "owner"
    assert c.put("/api/team/u1", headers=partner, json={"owner": True}).status_code == 200

    # the contact address on the privacy page
    assert c.get("/api/public/contact").json()["contact"] == ""
    bad = c.put("/api/brand", headers=owner, json={"name": "SDU", "contact": "not an email"})
    assert bad.status_code == 422
    assert c.put("/api/brand", headers=owner, json={"name": "SDU", "contact": " info@example.com "}).status_code == 200
    assert c.get("/api/public/contact").json()["contact"] == "info@example.com"
    assert c.get("/api/public/libraries/c").json()["brand"]["contact"] == "info@example.com"
