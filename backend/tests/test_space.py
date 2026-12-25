# The reader's own space: basic cards per industry, groups, advisers, the personal edition
# switch and its monthly limit, older issues, and cards kept on the desk.
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import lens  # noqa: E402

TOC = [{"section": "GST", "items": [{"title": "E-way bill number changes", "page": 2}, {"title": "Refund form", "page": 4}]},
       {"section": "Income tax", "items": [{"title": "Aircraft leasing dividends", "page": 1}]}]


def test_parse_keeps_act_and_drops_it_for_unrelated():
    cards = lens.parse_cards({"cards": [
        {"n": 1, "relevance": "high", "headline": "Your e-way bills change", "brief": "New number.", "act": "Ask your vendor to confirm."},
        {"n": 3, "relevance": "none", "headline": "Leasing", "brief": "About aircraft.", "act": "Nothing."},
    ]}, lens.updates_of(TOC))
    assert cards[0]["act"] == "Ask your vendor to confirm." and cards[1]["act"] == ""
    assert lens.for_readers(cards)[0]["act"] == "Ask your vendor to confirm."
    assert lens.set_aside(cards) == ["Aircraft leasing dividends"]


def test_prompt_speaks_to_the_reader():
    p = lens.prompt(industry="Mining and metals", firm="Singhvi Dev & Unni LLP", short="SDU", title="Communique", issue="December 2026")
    assert "your business" in p and "for Mining and metals businesses" in p  # told never to write that
    a = lens.prompt(industry=lens.ADVISERS, firm="F", short="F", title="T", issue="I")
    assert "Tell clients" in a
    me = lens.prompt(industry="", firm="F", short="F", title="T", issue="I",
                     reader={"name": "Arjun Menon", "organisation": "Northfield Minerals", "industries": ["Mining and metals", "Energy and power"], "describes": "group"})
    assert "Arjun Menon" in me and "Northfield Minerals" in me and "set part" in me


def test_space(monkeypatch):
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    from fastapi.testclient import TestClient
    import server
    server.db = mm.AsyncMongoMockClient()["space"]
    loop = asyncio.new_event_loop()
    run = loop.run_until_complete
    run(server.db.workspaces.insert_one({"id": "1", "plan": "premium"}))
    run(server.db.libraries.insert_one({"id": "L1", "slug": "comm", "title": "Communique", "owner_hash": "ws:1", "is_deleted": False, "created_at": "2026-01-01",
                                        "items": [{"flipbook_id": "F2", "label": "December 2026", "date": "2026-12", "shelf": "monthly"},
                                                  {"flipbook_id": "F1", "label": "November 2026", "date": "2026-11", "shelf": "monthly"}]}))
    for f in ("F1", "F2"):
        run(server.db.flipbooks.insert_one({"id": f, "is_deleted": False, "status": "ready", "toc": TOC}))
        run(server.db.pagetext.insert_one({"flipbook_id": f, "page": 2, "text": "The e-way bill number takes a new format from 1 January 2027 for every consignment."}))
    calls = []

    async def fake(pages, updates, **kw):
        who = (kw.get("reader") or {}).get("name") or kw["industry"]
        calls.append(who)
        mining = kw["industry"] == "Mining and metals" or kw.get("reader")
        return {"note": f"Note for {who}", "cards": lens.parse_cards({"cards": [
            {"n": 1, "relevance": "high" if mining else "some", "headline": f"E-way for {who}", "brief": "New number format.", "act": "Ask your vendor."},
            {"n": 2, "relevance": "some" if mining else "high", "headline": f"Refunds for {who}", "brief": "Form changed.", "act": "Send us the working."},
            {"n": 3, "relevance": "none", "headline": "Leasing", "brief": "Aircraft.", "act": ""}]}, updates)}
    monkeypatch.setattr(lens, "write_cards", fake)
    monkeypatch.setattr(lens, "key", lambda: "k")
    server.app.dependency_overrides[server.require_manager] = lambda: "ws:1"
    server.app.dependency_overrides[server.require_prime] = lambda: "ws:1"
    c = TestClient(server.app)

    def space(tok=None, **params):
        h = {"X-Reader": tok} if tok else {}
        for _ in range(40):
            r = c.get("/api/public/libraries/comm/space", params=params, headers=h)
            if r.status_code != 200 or (r.json()["status"] != "preparing" and not r.json().get("partial")):
                return r
            run(asyncio.sleep(0.05))
        return r

    try:
        # a visitor with no industry is asked to pick one; with one, gets the basic cards, one in full
        assert space().json()["status"] == "pick"
        r = space(industry="Mining and metals").json()
        assert r["status"] == "ready" and r["edition"] == "basic" and r["latest"] and r["next"] == "F1"
        assert r["cards"][0]["headline"] == "E-way for Mining and metals" and r["cards"][0]["act"] == "Ask your vendor."
        assert r["cards"][1].get("locked") and r["aside"] == ["Aircraft leasing dividends"] and r["note"] == "Note for Mining and metals"
        # visitors can't go back into older issues
        assert c.get("/api/public/libraries/comm/space", params={"fid": "F1", "industry": "Mining and metals"}).status_code == 401
        # a group: both industries, each update once, tagged with the part it touches most
        tok = c.post("/api/public/libraries/comm/register", json={"name": "Arjun Menon", "email": "arjun@example.com", "password": "longpassword",
                                                                   "organisation": "Northfield Minerals", "industries": ["Mining and metals", "Real estate and construction"],
                                                                   "describes": "group"}).json()["token"]
        r = space(tok).json()
        assert r["describes"] == "group" and [x["part"] for x in r["cards"]] == ["Mining", "Real estate"]
        assert c.get("/api/public/libraries/comm/me", headers={"X-Reader": tok}).json()["edition"] == "basic"
        # an older issue keeps only what matters most
        r = space(tok, fid="F1").json()
        assert r["status"] == "ready" and all(x["relevance"] == "high" for x in r["cards"]) and r["aside"] == [] and r["next"] is None
        # an adviser gets the advisers' set
        c.put("/api/public/libraries/comm/me", json={"describes": "adviser"}, headers={"X-Reader": tok})
        assert space(tok).json()["keys"] == ["Advisers"]
        c.put("/api/public/libraries/comm/me", json={"describes": "one", "industries": ["Mining and metals"]}, headers={"X-Reader": tok})
        # the firm switches on the personal edition: written once for this reader, editable by staff
        sid = run(server.db.subscribers.find_one({"email": "arjun@example.com"}))["id"]
        assert c.put(f"/api/libraries/L1/subscribers/{sid}/personal", json={"on": True}).json()["personal"]
        run(server.db.subscribers.update_many({}, {"$set": {"proven_from": 1}}))  # shown to be who they are (their personal link, say)
        r = space(tok).json()
        assert r["edition"] == "personal" and r["note"] == "Note for Arjun Menon" and r["cards"][0]["headline"] == "E-way for Arjun Menon"
        n = calls.count("Arjun Menon")
        space(tok)
        assert calls.count("Arjun Menon") == n  # stored, not written again
        assert c.get("/api/libraries/L1/personal").json() == {"cap": 25, "used": 1, "month": server.now_iso()[:7], "readers": 1}
        assert c.put(f"/api/libraries/L1/subscribers/{sid}/personal/F2/card", json={"idx": 0, "act": "Call us this week."}).status_code == 200
        assert space(tok).json()["cards"][0]["act"] == "Call us this week."
        # a second reader over the monthly limit gets the basic edition
        c.put("/api/libraries/L1/personal", json={"cap": 1})
        tok2 = c.post("/api/public/libraries/comm/register", json={"name": "Priya Shah", "email": "priya@example.com", "password": "longpassword",
                                                                    "industries": ["Mining and metals"]}).json()["token"]
        sid2 = run(server.db.subscribers.find_one({"email": "priya@example.com"}))["id"]
        c.put(f"/api/libraries/L1/subscribers/{sid2}/personal", json={"on": True})
        r = space(tok2).json()
        assert r["edition"] == "basic" and "Priya Shah" not in calls
        # switching it off goes back to basic
        c.put(f"/api/libraries/L1/subscribers/{sid}/personal", json={"on": False})
        assert space(tok).json()["edition"] == "basic"
        # a kept card lands on the desk once
        body = {"kind": "card", "flipbook_id": "F2", "page": 2, "title": "E-way for Mining and metals", "a": "New number format.", "act": "Ask your vendor."}
        d1 = c.post("/api/public/libraries/comm/desk", json=body, headers={"X-Reader": tok}).json()
        d2 = c.post("/api/public/libraries/comm/desk", json=body, headers={"X-Reader": tok}).json()
        assert d1["id"] == d2["id"] and d1["a"] == "New number format." and d1["act"] == "Ask your vendor."
        # forgetting the reader removes their personal edition too
        assert c.delete("/api/public/libraries/comm/me", headers={"X-Reader": tok}).status_code == 200
        assert run(server.db.lens_personal.count_documents({"sid": sid})) == 0
    finally:
        server.app.dependency_overrides.clear()
