# Registering pays off: one sample industry brief for visitors, every brief once registered,
# and registration that carries the reader's own edition (industries, topics, newsletter).
# Runs the real API against an in-memory MongoDB (mongomock-motor), so no server is needed.
import asyncio
import os
import sys

import pytest

mm = pytest.importorskip("mongomock_motor")
pytest.importorskip("fastapi")

os.environ.setdefault("MONGO_URL", "mongodb://mock")
os.environ.setdefault("DB_NAME", "flipcraft_test")
os.environ.setdefault("JWT_SECRET", "test-secret-for-register-value")
os.environ["GEMINI_API_KEY"] = "test-key"
os.environ["KEEP_AWAKE"] = "0"

import motor.motor_asyncio  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = mm.AsyncMongoMockClient
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import server  # noqa: E402
import lens as lens_mod  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

SLUG = "monthly-communique"
IND = "Real estate and construction"
TOC = [{"section": "GST", "items": [{"title": "Credit on lease rent", "page": 2}, {"title": "New return form", "page": 3}]},
       {"section": "Income tax", "items": [{"title": "TDS on rent", "page": 5}]}]


def seed():
    db = server.db

    async def go():
        for c in ("libraries", "flipbooks", "lens", "subscribers", "workspaces", "hits"):
            await db[c].delete_many({})
        await db.workspaces.insert_one({"id": "w1", "name": "SDU", "plan": "pro_plus"})
        await db.flipbooks.insert_many([
            {"id": "dec", "status": "ready", "is_deleted": False, "toc": TOC},
            {"id": "nov", "status": "ready", "is_deleted": False, "toc": TOC},
        ])
        await db.libraries.insert_one({"id": "lib1", "slug": SLUG, "title": "Monthly Communique", "owner_hash": "ws:w1", "is_deleted": False,
                                       "items": [{"flipbook_id": "dec", "date": "2026-12", "shelf": "monthly"},
                                                 {"flipbook_id": "nov", "date": "2026-11", "shelf": "monthly"}]})
        cards = [{"idx": i, "page": u["page"], "section": u["section"], "title": u["title"], "relevance": "high" if i == 0 else "medium",
                  "headline": f"Headline {i}", "brief": f"Brief number {i} for real estate."} for i, u in enumerate(lens_mod.updates_of(TOC))]
        await db.lens.insert_one({"library_id": "lib1", "flipbook_id": "dec", "industry": IND, "status": "ready",
                                  "toc_hash": lens_mod.toc_hash(TOC), "v": lens_mod.VERSION, "cards": cards})
    asyncio.run(go())


@pytest.fixture()
def api():
    seed()
    return TestClient(server.app)


def lens(api, token=None):
    h = {"X-Reader": token} if token else {}
    return api.get(f"/api/public/libraries/{SLUG}/lens", params={"industry": IND}, headers=h).json()


def register(api, **extra):
    body = {"mode": "join", "name": "Asha Rao", "email": "asha@example.com", "password": "longpassword", **extra}
    return api.post(f"/api/public/libraries/{SLUG}/register", json=body)


def test_visitor_reads_one_brief_and_sees_the_rest(api):
    out = lens(api)
    assert out["status"] == "ready" and out["known"] is False
    cards = out["cards"]
    assert len(cards) == 3
    assert cards[0]["brief"] and not cards[0].get("locked")
    assert all(c["locked"] and c["brief"] == "" and c["headline"] for c in cards[1:])


def test_registered_reader_reads_every_brief(api):
    r = register(api)
    assert r.status_code == 200
    out = lens(api, r.json()["token"])
    assert out["known"] is True
    assert all(c["brief"] and not c.get("locked") for c in out["cards"])


def test_registering_keeps_their_edition(api):
    r = register(api, organisation="Rao Builders", industries=[IND], interests=["GST"], newsletter=True)
    assert r.status_code == 200
    tok = r.json()["token"]
    me = api.get(f"/api/public/libraries/{SLUG}/me", headers={"X-Reader": tok}).json()
    assert me["industries"] == [IND] and "GST" in me["interests"] and me["has_password"] is True and me["own"] is True
    sub = asyncio.run(server.db.subscribers.find_one({"email": "asha@example.com"}))
    assert sub["newsletter"] is True and sub["organisation"] == "Rao Builders" and sub["status"] == "new"


def test_plain_registration_still_works_and_opens_past_issues(api):
    r = register(api)
    assert r.status_code == 200
    tok = r.json()["token"]
    assert asyncio.run(server.gate_for("nov", None)) is not None  # a visitor is invited to register
    assert asyncio.run(server.gate_for("nov", tok)) is None  # a registered reader reads it
    assert asyncio.run(server.gate_for("dec", None)) is None  # the latest issue is open to everyone
    sub = asyncio.run(server.db.subscribers.find_one({"email": "asha@example.com"}))
    assert sub["newsletter"] is False


def test_sign_in_and_second_registration(api):
    register(api)
    again = register(api)
    assert again.status_code == 409
    ok = api.post(f"/api/public/libraries/{SLUG}/register", json={"mode": "signin", "email": "asha@example.com", "password": "longpassword"})
    assert ok.status_code == 200 and ok.json()["name"] == "Asha Rao"


def test_profile_shows_details_and_everything_can_change(api):
    tok = register(api, industries=[IND], interests=["GST"]).json()["token"]
    h = {"X-Reader": tok}
    me = api.get(f"/api/public/libraries/{SLUG}/me", headers=h).json()
    assert me["email"] == "asha@example.com" and me["newsletter"] is False
    out = api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={
        "name": "Asha  R. Rao", "designation": "CFO", "organisation": "Rao Builders", "show_company": True,
        "industries": ["Manufacturing", IND], "interests": ["Income Tax"], "newsletter": True}).json()
    assert out["name"] == "Asha R. Rao" and out["designation"] == "CFO" and out["show_company"] is True
    assert out["industries"] == ["Manufacturing", IND] and out["industry"] == "Manufacturing"
    assert out["interests"] == ["Income Tax"] and out["newsletter"] is True
    # remove everything again
    out = api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={"industries": [], "interests": [], "newsletter": False}).json()
    assert out["industries"] == [] and out["interests"] == [] and out["newsletter"] is False
    assert api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={"name": "  "}).status_code == 400


def test_someone_elses_link_cannot_change_their_details(api):
    register(api)
    tok = api.post(f"/api/public/libraries/{SLUG}/link", json={"e": "asha@example.com"}).json()["token"]
    h = {"X-Reader": tok}
    me = api.get(f"/api/public/libraries/{SLUG}/me", headers=h).json()
    assert "email" not in me and me["own"] is False
    assert api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={"name": "Someone else"}).status_code == 403
    assert api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={"newsletter": False}).status_code == 403
    assert api.put(f"/api/public/libraries/{SLUG}/me", headers=h, json={"interests": ["GST"]}).status_code == 403


def test_a_known_reader_on_their_own_device_just_adds_a_password(api):
    """Someone we already know on this device (with a desk) registers by adding a password;
    a stranger who only types their email still can't take that space."""
    import asyncio as _a
    db = server.db

    async def known():
        await db.subscribers.insert_one({"id": "k1", "library_id": "lib1", "email": "kiran@example.com", "name": "Kiran", "status": "new", "owner_hash": "ws:w1"})
        await db.desk.insert_one({"library_id": "lib1", "sid": "k1", "kind": "page", "flipbook_id": "dec", "page": 1})
    _a.run(known())
    body = {"mode": "join", "name": "Kiran", "email": "kiran@example.com", "password": "longpassword"}
    stranger = api.post(f"/api/public/libraries/{SLUG}/register", json=body)
    assert stranger.status_code == 409
    other = server.make_reader_token("k1", "lib1", own=False)  # from the issue email: knowing the address isn't proof
    assert api.post(f"/api/public/libraries/{SLUG}/register", json=body, headers={"X-Reader": other}).status_code == 409
    mine = server.make_reader_token("k1", "lib1", own=True)
    r = api.post(f"/api/public/libraries/{SLUG}/register", json=body, headers={"X-Reader": mine})
    assert r.status_code == 200
    ok = api.post(f"/api/public/libraries/{SLUG}/register", json={"mode": "signin", "email": "kiran@example.com", "password": "longpassword"})
    assert ok.status_code == 200 and ok.json()["name"] == "Kiran"
