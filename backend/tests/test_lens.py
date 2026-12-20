# Industry briefs: card parsing, the 60-word limit and what readers see. No server needed.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import lens  # noqa: E402
import personal  # noqa: E402

TOC = [{"section": "GST", "items": [{"title": "Credit on lease rent", "page": 2}, {"title": "New return form", "page": 3}]},
       {"section": "Mining", "items": [{"title": "Royalty on minerals", "page": 5}]}]


def test_updates_follow_contents_order():
    u = lens.updates_of(TOC)
    assert [x["idx"] for x in u] == [0, 1, 2]
    assert u[2] == {"idx": 2, "section": "Mining", "title": "Royalty on minerals", "page": 5}
    assert lens.toc_hash(TOC) == lens.toc_hash([dict(s) for s in TOC])


def test_clip_words_keeps_under_sixty():
    long = " ".join(["word"] * 50) + ". " + " ".join(["more"] * 30) + "."
    out = lens.clip_words(long)
    assert len(out.split()) <= 60 and out.endswith(".")
    assert lens.clip_words("Short one \u2014 fine.") == "Short one, fine."
    nostop = " ".join(["x"] * 80)
    assert len(lens.clip_words(nostop).split()) == 60 and lens.clip_words(nostop).endswith("…")


def test_parse_and_reader_view():
    data = {"cards": [
        {"n": 3, "relevance": "high", "headline": "Miners: royalty changes", "brief": "Royalty is revised."},
        {"n": 1, "relevance": "some", "headline": "Lease rent credit", "brief": "Credit is blocked."},
        {"n": 2, "relevance": "none", "headline": "Return form", "brief": "A new form."},
        {"n": 9, "relevance": "high", "headline": "Made up", "brief": "Not in the issue."},
        {"n": 1, "relevance": "high", "headline": "dup", "brief": "dup"},
    ]}
    cards = lens.parse_cards(data, lens.updates_of(TOC))
    assert [c["idx"] for c in cards] == [0, 1, 2]
    shown = lens.for_readers(cards)
    assert [c["idx"] for c in shown] == [2, 0]  # high first, unrelated left out
    cards[2]["hidden"] = True
    assert [c["idx"] for c in lens.for_readers(cards)] == [0]
    assert "hidden" not in shown[0] and shown[0]["page"] == 5


def test_industries_cleaned():
    assert personal.clean_industries(["Mining and metals", "made up", "Other", "Real estate and construction"]) == ["Mining and metals", "Real estate and construction"]
    assert personal.clean_industries(["Other"]) == ["Other"]
    assert len(personal.clean_industries(personal.INDUSTRIES)) == personal.MAX_INDUSTRIES
    assert personal.industries_of({"industry": "Banking and NBFC"}) == ["Banking and NBFC"]
    assert "mining and metals and insurance" in personal.industry_note(["Mining and metals", "Insurance"])


def test_lens_api_writes_once_and_staff_can_edit(monkeypatch):
    import asyncio
    import pytest
    mm = pytest.importorskip("mongomock_motor")
    os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
    os.environ.setdefault("DB_NAME", "test")
    os.environ.setdefault("JWT_SECRET", "test-secret")
    from fastapi.testclient import TestClient
    import server
    server.db = mm.AsyncMongoMockClient()["lens"]
    loop = asyncio.new_event_loop()
    loop.run_until_complete(server.db.workspaces.insert_one({"id": "1", "plan": "premium"}))
    loop.run_until_complete(server.db.libraries.insert_one({"id": "L1", "slug": "comm", "title": "Communique", "owner_hash": "ws:1", "is_deleted": False,
                                                            "created_at": "2026-01-01", "items": [{"flipbook_id": "F1", "label": "Nov 2026", "date": "2026-11", "shelf": "monthly"}]}))
    loop.run_until_complete(server.db.flipbooks.insert_one({"id": "F1", "is_deleted": False, "status": "ready", "toc": TOC}))
    loop.run_until_complete(server.db.pagetext.insert_one({"flipbook_id": "F1", "page": 2, "text": "GST credit on lease rentals of immovable property is blocked from 1 December 2026."}))
    calls = []

    async def fake(pages, updates, **kw):
        calls.append(kw["industry"])
        return {"note": "", "cards": lens.parse_cards({"cards": [{"n": 1, "relevance": "high", "headline": "Builders lose lease credit", "brief": "Credit on lease rent is blocked."},
                                           {"n": 3, "relevance": "none", "headline": "Royalty", "brief": "Mining royalty."}]}, updates)}
    monkeypatch.setattr(lens, "write_cards", fake)
    monkeypatch.setattr(lens, "key", lambda: "k")
    server.app.dependency_overrides[server.require_owner] = lambda: "ws:1"
    c = TestClient(server.app)
    try:
        assert c.get("/api/public/libraries/comm/lens", params={"industry": "Not real"}).status_code == 400
        first = c.get("/api/public/libraries/comm/lens", params={"industry": "Real estate and construction"}).json()
        assert first["status"] in ("preparing", "ready")
        for _ in range(20):
            r = c.get("/api/public/libraries/comm/lens", params={"industry": "Real estate and construction"}).json()
            if r["status"] == "ready":
                break
            loop.run_until_complete(asyncio.sleep(0.05))
        assert r["status"] == "ready" and [x["headline"] for x in r["cards"]] == ["Builders lose lease credit"]
        assert calls == ["Real estate and construction"]
        # staff: edit within 60 words, too long refused, show the unrelated one
        base = "/api/libraries/L1/items/F1/lens"
        assert c.put(f"{base}/card", json={"industry": "Real estate and construction", "idx": 0, "brief": " ".join(["w"] * 61)}).status_code == 400
        assert c.put(f"{base}/card", json={"industry": "Real estate and construction", "idx": 0, "brief": "Edited brief."}).status_code == 200
        c.put(f"{base}/card", json={"industry": "Real estate and construction", "idx": 2, "hidden": False})
        r = c.get("/api/public/libraries/comm/lens", params={"industry": "Real estate and construction"}).json()
        # a visitor reads the first brief in full and sees the headline of the rest
        assert [x["brief"] for x in r["cards"]] == ["Edited brief.", ""] and r["cards"][1]["locked"] and calls == ["Real estate and construction"]
        tok = c.post("/api/public/libraries/comm/register", json={"name": "Asha", "email": "asha@example.com", "password": "longpassword"}).json()["token"]
        r = c.get("/api/public/libraries/comm/lens", params={"industry": "Real estate and construction"}, headers={"X-Reader": tok}).json()
        assert [x["brief"] for x in r["cards"]] == ["Edited brief.", "Mining royalty."] and calls == ["Real estate and construction"]
        assert c.get(base).json()["sets"][0]["industry"] == "Real estate and construction"
    finally:
        server.app.dependency_overrides.clear()


def test_next_step_never_leads_to_the_firm():
    import lens
    cards = [{"idx": 0, "page": 1, "section": "GST", "title": "t", "relevance": "high", "headline": "h", "brief": "b", "act": "Send us your refund working and we'll check it."},
             {"idx": 1, "page": 2, "section": "GST", "title": "t2", "relevance": "high", "headline": "h2", "brief": "b2", "act": "Ask your ERP vendor to confirm the new format."}]
    out = lens.for_readers(cards)
    assert [c["act"] for c in out] == ["", "Ask your ERP vendor to confirm the new format."]
