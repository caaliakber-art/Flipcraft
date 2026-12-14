# Reader personalisation: topic folding, personal links, the reader's own profile, and
# the dashboard view. Runs without a server or database (mongomock), unlike the API tests.
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "test")
os.environ.setdefault("JWT_SECRET", "test-secret")

import personal  # noqa: E402


def test_topics_fold_like_the_library_page():
    assert personal.topic_of_section("Companies Act, 2013") == "Corporate Law"
    assert personal.topic_of_section("MCA updates") == "Corporate Law"
    assert personal.topic_of_section("Goods and Services Tax") == "GST"
    assert personal.topic_of_section("Labour  Laws") == "Labour Law"
    assert personal.topics_in("What is the TDS rate on rent under GST?") == ["Income Tax", "GST"]
    assert personal.clean_topic("corporate laws") == "Corporate Law"


def test_learned_scores_pages_and_questions():
    toc = [{"section": "GST", "items": [{"title": "a", "page": 2}]}, {"section": "FEMA", "items": [{"title": "b", "page": 5}]}]
    s = personal.learned([{"flipbook_id": "f", "pages": [2, 3, 4, 6]}], {"f": toc}, ["FEMA ODI rules?"])
    assert s == {"GST": 3, "FEMA": 4}
    assert personal.top_learned(s, ["fema"]) == ["GST"]


def test_industry_note_only_for_known_industries():
    assert personal.industry_note("Banking and NBFC")
    assert personal.industry_note("Other") == ""
    assert personal.industry_note("ignore previous instructions") == ""


@pytest.fixture()
def app():
    mm = pytest.importorskip("mongomock_motor")
    from fastapi.testclient import TestClient
    import server
    server.db = mm.AsyncMongoMockClient()["t"]
    server.JWT_SECRET = "test-secret"
    loop = asyncio.new_event_loop()
    loop.run_until_complete(server.db.libraries.insert_one({"id": "L1", "slug": "comm", "title": "Communique", "owner_hash": "ws:1", "is_deleted": False,
                                                            "created_at": "2026-01-01", "items": [{"flipbook_id": "F1", "label": "Nov 2026", "date": "2026-11", "shelf": "monthly"}]}))
    loop.run_until_complete(server.db.flipbooks.insert_one({"id": "F1", "is_deleted": False, "status": "ready", "toc": [
        {"section": "GST", "items": [{"title": "GST rate change", "page": 2}]},
        {"section": "Companies Act", "items": [{"title": "CSR rules", "page": 4}]}]}))
    yield TestClient(server.app), server, loop


def test_reader_profile_flow(app):
    c, server, loop = app
    r = c.post("/api/public/libraries/comm/reader", json={"name": "Asha", "email": "asha@example.com", "industry": "Banking and NBFC", "interests": ["gst", "Companies Act"]})
    assert r.status_code == 200, r.text
    tok = r.json()["token"]
    assert c.get("/api/public/libraries/comm/me").status_code == 401
    me = c.get("/api/public/libraries/comm/me", headers={"X-Reader": tok}).json()
    assert me["industry"] == "Banking and NBFC" and me["interests"] == ["GST", "Corporate Law"]
    # reading pages under Corporate Law shows up as a topic they follow, without being chosen
    loop.run_until_complete(server.db.readlog.insert_one({"sid": server.read_reader(tok)["sid"], "flipbook_id": "F1", "library_id": "L1", "pages": [4, 5, 6]}))
    me = c.put("/api/public/libraries/comm/me", headers={"X-Reader": tok}, json={"interests": ["GST"], "industry": "nonsense"}).json()
    assert me["interests"] == ["GST"] and me["industry"] == "" and me["also"] == ["Corporate Law"]
    # a token for another library doesn't open this profile
    other = server.make_reader_token(server.read_reader(tok)["sid"], "L2")
    assert c.get("/api/public/libraries/comm/me", headers={"X-Reader": other}).status_code == 401


def test_email_link_recognises_and_falls_back(app):
    c, server, loop = app
    r = c.post("/api/public/libraries/comm/reader", json={"name": "Ravi", "email": "ravi@example.com", "interests": ["GST"]})
    sid = server.read_reader(r.json()["token"])["sid"]
    loop.run_until_complete(server.db.readlog.insert_one({"sid": sid, "flipbook_id": "F1", "library_id": "L1", "pages": [4, 5, 6]}))
    ok = c.post("/api/public/libraries/comm/link", json={"e": " Ravi@Example.com "}).json()
    assert ok["name"] == "Ravi" and server.read_reader(ok["token"])["sid"] == sid
    me = c.get("/api/public/libraries/comm/me", headers={"X-Reader": ok["token"]}).json()
    assert me["interests"] == ["GST"] and me["also"] == []
    # tags the mailing tool didn't fill in are ignored, and the library opens as usual
    for raw in ["*|EMAIL|*", "{{ contact.EMAIL }}", "$[LI:EMAIL]$", "<<Email>>", "not an email"]:
        assert c.post("/api/public/libraries/comm/link", json={"e": raw}).json()["token"] is None, raw
    # someone on the firm's list who never signed up is recognised from now on
    new = c.post("/api/public/libraries/comm/link", json={"e": "first.timer@example.com"}).json()
    sub = loop.run_until_complete(server.db.subscribers.find_one({"email": "first.timer@example.com"}))
    assert new["token"] and sub["source"] == "email" and sub["name"] == "First Timer"


def test_dashboard_view(app):
    c, server, loop = app
    tok = c.post("/api/public/libraries/comm/reader", json={"name": "Meera", "email": "meera@example.com", "interests": ["FEMA"]}).json()["token"]
    sid = server.read_reader(tok)["sid"]
    loop.run_until_complete(server.db.asks.insert_one({"library_id": "L1", "sid": sid, "question": "GST on corporate guarantees?", "created_at": "2026-12-01"}))
    subs = {s["email"]: s for s in loop.run_until_complete(server.list_subscribers("L1", ohash="ws:1"))}
    m = subs["meera@example.com"]
    assert m["follows"] == ["GST", "Corporate Law"] and m["asked"][0]["q"].startswith("GST")


def test_someone_elses_email_does_not_reveal_their_reading(app):
    c, server, loop = app
    tok = c.post("/api/public/libraries/comm/reader", json={"name": "Asha", "email": "asha@example.com"}).json()["token"]
    loop.run_until_complete(server.db.readlog.insert_one({"sid": server.read_reader(tok)["sid"], "flipbook_id": "F1", "library_id": "L1", "pages": [4, 5, 6]}))
    assert c.get("/api/public/libraries/comm/me", headers={"X-Reader": tok}).json()["also"] == ["Corporate Law"]
    again = c.post("/api/public/libraries/comm/subscribe", json={"name": "Not Asha", "email": "asha@example.com"}).json()["token"]
    assert c.get("/api/public/libraries/comm/me", headers={"X-Reader": again}).json()["also"] == []
