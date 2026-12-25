# An owner deletes a library for good. Never one that holds issues, never without its name, and
# never anything that belongs to the library beside it.
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

URL = "/api/libraries/L2/remove"
NAME = {"name": "Trial Library"}


@pytest.fixture
def two(request):
    """The real library (L1, one issue) and a trial one (L2, no issues), each with one of everything."""
    server, run = setup(request.node.name)
    from fastapi.testclient import TestClient
    d = server.db
    run(d.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    run(d.libraries.insert_one({"id": "L2", "slug": "trial", "title": "Trial Library", "owner_hash": "ws:1", "is_deleted": False, "created_at": "2026-12-25", "items": []}))
    run(d.libraries.insert_one({"id": "L9", "slug": "other", "title": "Trial Library", "owner_hash": "ws:9", "is_deleted": False, "created_at": "2026-12-25", "items": []}))
    run(d.subscribers.insert_one({"id": "s2", "library_id": "L2", "name": "Tara", "email": "a@example.com", "created_at": "2026-12-25"}))
    for lid, sid, slug in (("L1", "s1", "c"), ("L2", "s2", "trial")):
        for name in server.LIBRARY_COLLECTIONS:
            if name in ("subscribers", "material", "audio", "prime_input"):
                continue
            run(d[name].insert_one({"id": f"{name}-{lid}", "library_id": lid, "sid": sid, "flipbook_id": "F12", "question": "q", "code": f"{name}{lid}"}))
        run(d.readlog.insert_one({"sid": sid, "flipbook_id": "OLD"}))  # written before history named its library
        run(d.material.insert_one({"library_id": lid, "scope": "reader", "key": sid, "files": [{"id": "x", "path": f"mat-{lid}"}]}))
        run(d.material.insert_one({"library_id": lid, "scope": "company", "key": "acme", "files": [{"id": "y", "path": f"co-{lid}"}]}))
        run(d.prime_input.insert_one({"library_id": lid, "flipbook_id": "F12", "sid": sid, "text": "t", "files": [{"id": "z", "path": f"month-{lid}"}]}))
        run(d.audio.insert_one({"library_id": lid, "flipbook_id": "F12", "path": f"audio-{lid}"}))
        run(d.reels.insert_one({"id": f"r-{lid}", "lid": lid, "slug": slug, "video": f"video-{lid}", "poster": "shared-poster"}))
        run(d.shortlinks.insert_one({"code": f"k{lid}", "target": {"slug": slug}}))
        run(d.files.insert_many([{"storage_path": f"{k}-{lid}", "is_deleted": False} for k in ("mat", "co", "month", "audio", "video")]))
    run(d.files.insert_one({"storage_path": "shared-poster", "is_deleted": False}))
    gone = []

    class Store:
        def delete_object(self, Bucket, Key):
            gone.append(Key)
    old, server.store = server.store, Store()
    yield server, run, TestClient(server.app), gone
    server.store = old


def everything(server, run, skip=()):
    d = server.db
    return {n: sorted(str(x) for x in run(d[n].find({}).to_list(1000))) for n in run(d.list_collection_names()) if n not in skip}


def head(server, uid="u1"):
    return {"Authorization": "Bearer " + server.make_token(uid, "1")}


def test_removes_the_trial_library_and_nothing_else(two):
    server, run, c, gone = two
    d, O = server.db, head(server)
    before = everything(server, run)
    assert c.get(URL, headers=O).json() == {"title": "Trial Library", "issues": 0, "readers": 1, "comments": 1, "questions": 1, "videos": 1}
    assert everything(server, run) == before  # looking changes nothing
    assert c.post(URL, json=NAME, headers=O).json() == {"ok": True}

    assert sorted(gone) == ["audio-L2", "co-L2", "mat-L2", "month-L2", "video-L2"]  # the poster is still used by the other library
    after = everything(server, run)
    left = lambda x: "'L2'" not in x and "'s2'" not in x and "'trial'" not in x and "-L2'" not in x  # noqa: E731
    for name, rows in before.items():
        if name == "files":  # file records are marked, as everywhere else
            assert sorted(f["storage_path"] for f in run(d.files.find({"is_deleted": True}).to_list(50))) == sorted(gone)
        else:
            assert after.get(name, []) == [x for x in rows if left(x)], name
    assert [x["id"] for x in c.get("/api/libraries", headers=O).json()] == ["L1"]
    assert c.get("/api/public/libraries/trial").status_code == 404
    assert c.get("/api/public/libraries/c").status_code == 200
    assert c.post(URL, json=NAME, headers=O).status_code == 404


def test_refusals_change_nothing(two):
    server, run, c, gone = two
    d, O = server.db, head(server)
    run(d.members.update_one({"user_id": "u2"}, {"$set": {"level": "partner"}}))
    before = everything(server, run)
    assert c.post(URL, json=NAME).status_code == 401
    for u in (URL, "/api/libraries/L1/remove"):
        assert c.get(u, headers=head(server, "u2")).status_code == 403  # senior access, but not an owner
        assert c.post(u, json=NAME, headers=head(server, "u2")).status_code == 403
    for wrong in ("", "trial library", "Monthly Communique", "Trial"):
        assert c.post(URL, json={"name": wrong}, headers=O).status_code == 400
    r = c.post("/api/libraries/L1/remove", json={"name": "Monthly Communique"}, headers=O)  # the right name, but it holds an issue
    assert r.status_code == 409 and "1 issue" in r.json()["detail"]
    assert c.post("/api/libraries/L9/remove", json=NAME, headers=O).status_code == 404  # another firm's
    assert c.delete("/api/libraries/L1", headers=O).status_code == 405  # the old way in, with no questions asked
    assert everything(server, run) == before and gone == []


def test_a_restart_half_way_is_finished(two):
    server, run, c, gone = two
    d = server.db
    run(d.libraries.update_one({"id": "L2"}, {"$set": {"is_deleted": True, "removing": True}}))
    run(d.libraries.insert_one({"id": "L3", "slug": "old", "title": "Old", "owner_hash": "ws:1", "is_deleted": True, "items": []}))
    run(server.finish_removals())
    assert run(d.subscribers.count_documents({"library_id": "L2"})) == 0 and run(d.subscribers.count_documents({"library_id": "L1"})) == 1
    assert sorted(x["id"] for x in run(d.libraries.find({}).to_list(9))) == ["L1", "L3", "L9"]


def test_every_kind_of_record_has_an_answer():
    """A new collection in the backup must either go with its library or be named here."""
    server, _ = setup("remove_library_kinds")
    not_the_librarys = {"workspaces", "members", "users", "brands", "libraries", "flipbooks", "pagetext", "reactions", "stats", "visitors", "files", "access_requests"}
    by_another_key = {"reels", "shortlinks"}
    assert set(server.BACKUP_COLLECTIONS) - set(server.LIBRARY_COLLECTIONS) == not_the_librarys | by_another_key
