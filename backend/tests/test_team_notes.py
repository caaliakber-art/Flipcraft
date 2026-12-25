# Before the next issue: what readers asked and read, for the team; and the signed monthly
# note to each Personal edition reader, which reaches them only once a colleague publishes it.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def test_brief_counts_without_names():
    server, run = setup("brief")
    from fastapi.testclient import TestClient
    now = server.now_iso()
    run(server.db.asks.insert_many([
        {"id": "a1", "library_id": "L1", "sid": "s1", "question": "Is job work covered by e-way bills?", "covered": False, "created_at": now},
        {"id": "a2", "library_id": "L1", "question": "is job work  covered by e-way bills?", "covered": False, "created_at": now},
        {"id": "a3", "library_id": "L1", "question": "TDS on rent rate?", "covered": True, "created_at": now}]))
    run(server.db.comments.insert_one({"id": "c1", "library_id": "L1", "flipbook_id": "F12", "page": 3, "body": "Rent TDS for NRIs?", "audience": "firm",
                                       "status": "live", "parent": None, "author_kind": "reader", "author_name": "Arjun", "sid": "s1", "created_at": now}))
    run(server.db.stats.insert_one({"flipbook_id": "F12", "pages": {"1": 9, "3": 4}}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"interests": ["GST"], "industries": ["Mining and metals"]}}))
    c = TestClient(server.app)
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}  # any colleague
    b = c.get("/api/libraries/L1/brief", headers=G).json()
    assert b["questions"][0]["times"] == 2 and not b["questions"][0]["answered"]
    assert b["comments"][0]["area"] == "Income tax" and not b["comments"][0]["answered"]
    assert b["read_most"][0] == {"section": "GST", "views": 9}
    assert b["follows"] == [{"name": "GST", "readers": 1}] and b["industries"] == [{"name": "Mining and metals", "readers": 1}]
    assert "Arjun" not in str(b) and "a@example.com" not in str(b)

    async def themes(firm, asked, comments, read, follows):
        assert "Is job work covered by e-way bills?" in asked
        return [{"title": "Job work and e-way bills", "why": "Asked twice, not answered by the issue."}]
    server.lens_mod.write_themes = themes
    assert c.post("/api/libraries/L1/brief/themes", headers=G).json()["themes"][0]["title"] == "Job work and e-way bills"
    assert c.get("/api/libraries/L1/brief", headers=G).json()["themes"][0]["why"].startswith("Asked twice")
    assert c.get("/api/libraries/L1/brief").status_code == 401


def test_note_drafted_signed_and_shown_only_when_published():
    server, run = setup("notes")
    from fastapi.testclient import TestClient
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "manager", "title": "Senior Manager", "sees_prime": True}}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "industries": ["Mining"], "organisation": "Northfield Minerals"}}))
    run(server.db.asks.insert_one({"id": "a1", "library_id": "L1", "sid": "s1", "question": "Royalty on minerals and GST?", "created_at": server.now_iso()}))
    c = TestClient(server.app)
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    R = {"X-Reader": server.make_reader_token("s1", "L1")}
    lst = c.get("/api/libraries/L1/notes", headers=G).json()
    assert lst["readers"][0]["sid"] == "s1" and lst["readers"][0]["context"]["asked"] == ["Royalty on minerals and GST?"] and lst["readers"][0]["note"] is None

    async def note(firm, issue, reader, asked, read, said, signer, title, knows=""):
        assert signer == "Gita" and title == "Senior Manager" and reader["organisation"] == "Northfield Minerals"
        return "Arjun, you asked about royalty and GST. Page 2 of this issue covers it."
    server.lens_mod.write_note = note
    d = c.post("/api/libraries/L1/notes/s1/draft", headers=G).json()
    assert d["note"]["status"] == "draft" and d["note"]["text"].startswith("Arjun")

    async def show(slug, x_reader):
        sub = await server.db.subscribers.find_one({"id": "s1"}, {"_id": 0})
        return await server.db.team_notes.find_one({"sid": sub["id"], "status": "published"}, {"_id": 0})
    assert run(show("c", R["X-Reader"])) is None  # a draft never reaches the reader
    s = c.put("/api/libraries/L1/notes/s1", headers=G, json={"text": "Arjun, page 2 covers royalty and GST this month.", "publish": True}).json()
    assert s["note"]["status"] == "published" and s["note"]["by_name"] == "Gita" and s["note"]["by_title"] == "Senior Manager"
    assert run(show("c", R["X-Reader"]))["text"].startswith("Arjun, page 2")
    # a colleague not chosen to see Prime can't open the notes; and only Prime readers get notes
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "staff", "sees_prime": False}}))
    assert c.get("/api/libraries/L1/notes", headers=G).status_code == 403
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": False}}))
    assert c.put("/api/libraries/L1/notes/s1", headers=O, json={"text": "x", "publish": True}).status_code == 404


def test_note_guard_against_selling():
    import lens
    assert lens.plain("Page 2 covers the new royalty rules.")
    for bad in ("Our services can help with this.", "Do reach out to discuss.", "Happy to help with the filing.", "Let's schedule a call."):
        assert not lens.plain(bad), bad
