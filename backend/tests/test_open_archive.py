# Past issues open to everyone while what costs money or is personal stays with registered readers:
# Ask SDU, the full industry briefs, older issues' briefs, My desk and the PDF.
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import TOC, setup  # noqa: E402

U = "/api/public/libraries/c"
IND = "Real estate and construction"


def start(name, gate):
    os.environ["GEMINI_API_KEY"] = "test-key"
    server, run = setup(name)
    from fastapi.testclient import TestClient
    server.door_cache.clear(), server.library_cache.clear(), server.search_cache.clear()
    d = server.db
    run(d.workspaces.update_one({"id": "1"}, {"$set": {"plan": "pro_plus"}}))
    run(d.libraries.update_one({"id": "L1"}, {"$set": {"archive_gate": gate, "items": [
        {"flipbook_id": "F12", "label": "December 2026", "date": "2026-12", "shelf": "monthly"},
        {"flipbook_id": "F11", "label": "November 2026", "date": "2026-11", "shelf": "monthly"}]}}))
    run(d.flipbooks.insert_one({"id": "F11", "title": "November 2026", "owner_hash": "ws:1", "toc": TOC, "page_count": 6, "is_deleted": False, "status": "ready", "created_at": server.now_iso()}))
    run(d.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    run(d.pagetext.insert_one({"flipbook_id": "F11", "page": 2, "text": "Gratuity rules changed for contract staff. " * 3}))
    for f in ("F11", "F12"):
        cards = [{"idx": i, "page": u["page"], "section": u["section"], "title": u["title"], "relevance": "high", "headline": f"H{i}", "brief": f"Brief {i}."}
                 for i, u in enumerate(server.lens_mod.updates_of(TOC))]
        run(d.lens.insert_one({"library_id": "L1", "flipbook_id": f, "industry": IND, "status": "ready", "toc_hash": server.lens_mod.toc_hash(TOC),
                               "v": server.lens_mod.VERSION, "cards": cards}))
    asked = []

    async def fake(**kw):
        asked.append(kw["question"])
        return {"answer": "Yes.", "covered": True, "handover": False, "sources": []}
    server.ask_mod.ask = fake
    return server, run, TestClient(server.app), asked


def ask(c, **h):
    return c.post(f"{U}/ask", headers=h, json={"question": "What changed in gratuity?"})


def test_open_archive_reads_and_searches_without_registering():
    server, run, c, _ = start("open-read", False)
    lib = c.get(U).json()
    assert lib["archive_gate"] is False and lib["invite_only"] is False
    assert c.get("/api/flipbooks/F11").status_code == 200
    hit = c.get(f"{U}/search", params={"q": "gratuity"}).json()["results"][0]
    assert hit["flipbook_id"] == "F11" and hit["snippet"] and not hit.get("locked")
    assert c.get(f"{U}/page", params={"flipbook_id": "F11", "page": 2}).status_code == 200


def test_open_archive_keeps_ai_and_personal_things_for_registered_readers():
    server, run, c, asked = start("open-ai", False)
    out = c.get(f"{U}/lens", params={"industry": IND}).json()
    assert out["known"] is False and [bool(x.get("locked")) for x in out["cards"]] == [False, True]
    for path in ("lens", "space"):
        assert c.get(f"{U}/{path}", params={"industry": IND, "fid": "F11"}).status_code == 401
    assert c.get(f"{U}/desk").status_code == 401 and c.get(f"{U}/pdf/F11").status_code == 401
    me = {"X-Reader": server.make_reader_token("s1", "L1")}
    assert not any(x.get("locked") for x in c.get(f"{U}/lens", params={"industry": IND, "fid": "F11"}, headers=me).json()["cards"])


@pytest.mark.parametrize("gate", [True, False])
def test_ask_is_for_registered_readers_and_the_team(gate):
    server, run, c, asked = start(f"open-ask-{gate}", gate)
    assert ask(c).status_code == 401 and ask(c).json()["detail"] == "ask_register"
    # an address typed into a link, a reader since removed and another library's reader are not a sign-in
    assert ask(c, **{"X-Reader": server.make_reader_token("s1", "L1", own=False)}).status_code == 401
    assert ask(c, **{"X-Reader": server.make_reader_token("gone", "L1")}).status_code == 401
    assert ask(c, **{"X-Reader": server.make_reader_token("s1", "L2")}).status_code == 401
    assert asked == []
    assert ask(c, **{"X-Reader": server.make_reader_token("s1", "L1")}).status_code == 200
    for uid in ("u1", "u2"):  # the owner and a colleague
        assert ask(c, Authorization="Bearer " + server.make_token(uid, "1")).status_code == 200
    r = c.post(f"{U}/register", json={"mode": "join", "name": "Asha Rao", "email": "asha@example.com", "password": "longpassword"})
    assert ask(c, **{"X-Reader": r.json()["token"]}).status_code == 200
    assert len(asked) == 4
