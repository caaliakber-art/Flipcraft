# An owner clears a question a reader asked: it goes from every list and count at once, for
# good, while limits still count it and the reader's own desk is left alone.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

STRAY, REAL = "Just testing this box", "Is GSTAT live?"


def test_removed_question_leaves_every_list():
    server, run = setup("remove_question")
    from fastapi.testclient import TestClient
    d, now = server.db, server.now_iso()
    run(d.asks.insert_many([
        {"id": "a1", "library_id": "L1", "sid": "s1", "question": STRAY, "answer": "Hello", "covered": False, "created_at": now},
        {"id": "a2", "library_id": "L1", "question": "just  testing THIS box", "answer": "Hello", "covered": False, "created_at": now},
        {"id": "a3", "library_id": "L1", "sid": "s1", "question": REAL, "answer": "Yes", "covered": False, "created_at": now},
        {"id": "a4", "library_id": "L2", "question": STRAY, "answer": "Hello", "covered": False, "created_at": now}]))
    run(d.subscribers.update_one({"id": "s1"}, {"$set": {"transcript": [{"q": STRAY, "a": "Hello"}, {"q": REAL, "a": "Yes"}]}}))
    run(d.desk.insert_one({"id": "k1", "library_id": "L1", "sid": "s1", "kind": "answer", "q": STRAY, "a": "Hello"}))
    run(d.briefs.insert_one({"library_id": "L1", "themes": [{"title": "Testing", "why": STRAY}], "made_at": now}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    url = "/api/libraries/L1/questions/remove"
    assert c.post(url, json={"question": STRAY}).status_code == 401
    assert c.post(url, json={"question": STRAY}, headers=G).status_code == 403  # a colleague who isn't an owner
    assert run(d.asks.count_documents({"library_id": "L1"})) == 3

    assert c.post(url, json={"question": STRAY}, headers=O).json() == {"removed": 2, "themes_cleared": True}
    pages = {p: c.get(f"/api/libraries/L1/{p}", headers=O) for p in ("questions", "brief", "insights", "subscribers")}
    for p, r in pages.items():
        assert r.status_code == 200 and "testing" not in r.text.lower(), p
    assert [q["question"] for q in pages["questions"].json()] == [REAL]
    assert [q["question"] for q in pages["brief"].json()["questions"]] == [REAL]
    assert pages["insights"].json()["kpis"]["questions_30"] == 1
    reader = pages["subscribers"].json()[0]
    assert [q["q"] for q in reader["asked"]] == [REAL] and [t["q"] for t in reader["transcript"]] == [REAL]

    assert run(server.asked_today("L1")) == 3  # the day's total still counts what was asked
    assert "testing" not in str(run(d.asks_removed.find({}).to_list(10))).lower()  # but not its words
    assert run(d.desk.count_documents({"id": "k1"})) == 1  # the reader's own copy
    assert run(d.asks.count_documents({"library_id": "L2"})) == 1  # another library
    assert c.post(url, json={"question": STRAY}, headers=O).status_code == 404

    run(server.erase_reader("L1", "s1"))
    assert run(d.asks_removed.count_documents({"sid": "s1"})) == 0


def test_older_themes_stay():
    server, run = setup("remove_question_themes")
    from fastapi.testclient import TestClient
    d = server.db
    run(d.asks.insert_one({"id": "a1", "library_id": "L1", "question": STRAY, "answer": "", "covered": True, "created_at": server.now_iso()}))
    run(d.briefs.insert_one({"library_id": "L1", "themes": [{"title": "GST", "why": "Asked often"}], "made_at": "2026-01-01T00:00:00+00:00"}))
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    r = TestClient(server.app).post("/api/libraries/L1/questions/remove", json={"question": STRAY}, headers=O).json()
    assert r == {"removed": 1, "themes_cleared": False}
