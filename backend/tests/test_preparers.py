# The Preparer level: uploads and edits issues, answers comments, writes Prime pieces for the clients
# they look after. Everything else is closed, nothing reaches a client before approval, and the level
# is off until the owner who sees Prime switches it on.
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

PIECE = {"title": "December", "intro": "", "points": [{"head": "A", "body": "B"}]}


def start(name):
    server, run = setup(name)
    from fastapi.testclient import TestClient
    run(server.db.workspaces.update_one({"id": "1"}, {"$set": {"owner_user_id": "u1"}}))
    run(server.db.users.insert_one({"id": "u4", "name": "Second owner", "email": "o2@example.com"}))
    run(server.db.members.insert_one({"workspace_id": "1", "user_id": "u4", "role": "owner"}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "organisation": "Harbour Lane Foods"}}))
    run(server.db.subscribers.insert_one({"id": "s2", "library_id": "L1", "name": "Meera", "email": "m@example.com", "personal": True,
                                          "organisation": "Quarry Hill", "created_at": "2026-12-01"}))
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    c = TestClient(server.app)
    H = lambda u: {"Authorization": "Bearer " + server.make_token(u, "1")}
    return server, run, c, H("u1"), H("u2"), H("u4")


def switched_on(c, O):
    assert c.put("/api/team/preparers", headers=O, json={"on": True}).status_code == 200
    assert c.put("/api/team/u2", headers=O, json={"preparer": True}).status_code == 200
    assert c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"profile": {"earns": "Tea", "decides": "Tax"}, "owner_uid": "u2"}).status_code == 200


def test_off_until_the_owner_who_sees_prime_turns_it_on():
    server, run, c, O, G, O2 = start("prep1")
    team = c.get("/api/team", headers=O).json()
    assert team["preparers_on"] is False and team["can_switch_preparers"]
    assert c.put("/api/team/u2", headers=O, json={"preparer": True}).status_code == 400
    for h in (G, O2):  # a colleague, and an owner who doesn't see Prime
        assert c.put("/api/team/preparers", headers=h, json={"on": True}).status_code == 403
    switched_on(c, O)
    assert c.get("/api/auth/me", headers=G).json()["prepares_prime"]
    assert c.get("/api/libraries/L1/notes", headers=G).status_code == 200
    # off again: Prime closes at once, and they stay on the small dashboard
    c.put("/api/team/preparers", headers=O, json={"on": False})
    me = c.get("/api/auth/me", headers=G).json()
    assert me["preparer"] and not me["prepares_prime"]
    assert c.get("/api/libraries/L1/notes", headers=G).status_code == 403
    assert c.get("/api/team", headers=G).status_code == 403


def test_every_other_address_is_closed():
    server, run, c, O, G, O2 = start("prep2")
    switched_on(c, O)
    known, closed = set(), 0
    for route in server.api.routes:
        path = route.path[len("/api"):]
        for method in route.methods - {"HEAD"}:
            known.add(f"{method} {path}")
            if path.startswith("/public/") or f"{method} {path}" in server.PREPARER_OPEN:
                continue
            url = re.sub(r"\{(\w+)(:path)?\}", lambda m: {"lid": "L1", "fid": "F12", "sid": "s1", "uid": "u2", "slug": "c"}.get(m.group(1), "x"), route.path)
            r = c.request(method, url, headers=G)
            assert r.status_code == 403 and "preparing issues" in r.json()["detail"], (method, path, r.status_code)
            closed += 1
    assert server.PREPARER_OPEN <= known, server.PREPARER_OPEN - known  # no stale names in the list
    for must in ("GET /libraries/{lid}/subscribers", "GET /backup", "GET /team", "POST /team", "DELETE /flipbooks/{fid}", "POST /libraries/{lid}/remove",
                 "POST /libraries/{lid}/email/send", "PUT /brand", "GET /libraries/{lid}/insights", "PUT /libraries/{lid}/prime/{sid}/reader"):
        assert must in known and must not in server.PREPARER_OPEN
    assert closed > 50


def test_issues_can_be_edited_but_not_taken_away():
    server, run, c, O, G, O2 = start("prep3")
    switched_on(c, O)
    run(server.db.flipbooks.insert_one({"id": "BAD", "title": "Broken", "owner_hash": "ws:1", "page_count": 0, "is_deleted": False, "status": "failed", "created_at": server.now_iso()}))
    run(server.db.libraries.update_one({"id": "L1"}, {"$push": {"items": {"flipbook_id": "BAD", "label": "Broken", "date": "2026-12"}}}))
    issue = {"flipbook_id": "F12", "label": "December 2026, corrected", "date": "2026-12"}
    assert c.put("/api/libraries/L1", headers=G, json={"items": []}).status_code == 403
    assert c.put("/api/libraries/L1", headers=G, json={"items": [issue], "title": "Mine now"}).status_code == 403
    assert c.put("/api/libraries/L1", headers=G, json={"items": [issue]}).json()["items"][0]["label"].endswith("corrected")
    assert c.put("/api/flipbooks/F12", headers=G, json={"title": "December"}).status_code == 200
    assert c.get("/api/libraries/L1/threads", headers=G).status_code == 200
    # everyone else keeps what they had
    assert c.put("/api/libraries/L1", headers=O, json={"title": "Monthly", "items": []}).status_code == 200


def test_only_their_clients_and_nothing_without_approval():
    server, run, c, O, G, O2 = start("prep4")
    switched_on(c, O)
    c.put("/api/libraries/L1/material/industry/Mining and metals", headers=O, json={"about": "How mines sell ore."})
    lst = c.get("/api/libraries/L1/notes", headers=G).json()
    assert [r["sid"] for r in lst["readers"]] == ["s1"] and lst["own_only"] and not lst["can_approve"]
    assert lst["colleagues"] == [] and lst["industries"] == []
    for body in ({"profile": {"earns": "x"}},):
        assert c.put("/api/libraries/L1/material/reader/s2", headers=G, json=body).status_code == 403
        assert c.put("/api/libraries/L1/material/company/quarry hill", headers=G, json=body).status_code == 403
        assert c.put("/api/libraries/L1/material/industry/Mining and metals", headers=G, json=body).status_code == 403
    assert c.put("/api/libraries/L1/prime/s2/month", headers=G, json={"text": "x"}).status_code == 403
    assert c.put("/api/libraries/L1/prepared/s2", headers=G, json=PIECE).status_code == 403
    assert c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"owner_uid": "u1"}).status_code == 403
    # they write, they can't show it, and asking tells the person who approves
    url = "/api/libraries/L1/prepared/s1"
    assert c.put("/api/libraries/L1/prime/s1/month", headers=G, json={"text": "Lead with refunds"}).status_code == 200
    assert c.put(url, headers=G, json={**PIECE, "publish": True, "nothing_confidential": True}).status_code == 403
    assert c.put("/api/libraries/L1/notes/s1", headers=G, json={"text": "Hello", "publish": True}).status_code == 403
    assert c.put(url, headers=G, json={"title": "", "ask_approval": True}).status_code == 400
    assert c.put(url, headers=G, json={**PIECE, "ask_approval": True}).json()["prepared"]["asked_by"] == "Gita"
    news = [n for n in c.get("/api/team/alerts", headers=O).json()["news"] if n["kind"] == "prime-check"]
    assert len(news) == 1 and news[0]["body"] == "Arjun"
    assert not c.get("/api/team/alerts", headers=O2).json()["news"]
    # approved: it can't be changed or pulled back by them
    done = c.put(url, headers=O, json={**PIECE, "publish": True, "nothing_confidential": True}).json()["prepared"]
    assert done["status"] == "published" and not done["asked_at"]
    assert c.put(url, headers=G, json={**PIECE, "title": "Changed"}).status_code == 409
    assert c.put("/api/libraries/L1/notes/s1", headers=O, json={"text": "Hello", "publish": True}).status_code == 200
    assert c.put("/api/libraries/L1/notes/s1", headers=G, json={"text": "Bye"}).status_code == 409


def test_what_they_type_waits_before_it_steers_the_cards():
    server, run, c, O, G, O2 = start("prep5")
    switched_on(c, O)
    sub = run(server.db.subscribers.find_one({"id": "s1"}, {"_id": 0}))
    cards = lambda: run(server.material_for("L1", sub, private=False))
    piece = lambda: run(server.material_for("L1", sub))
    c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"profile": {"earns": "Coffee"}, "about": "Opening in Kochi"})
    c.put("/api/libraries/L1/material/company/harbour lane foods", headers=G, json={"profile": {"operates": "Kerala"}})
    assert "Coffee" in piece() and "Kerala" in piece() and "Kochi" in piece()  # drafts use it straight away
    assert "Tea" in cards() and not any(x in cards() for x in ("Coffee", "Kerala", "Kochi"))
    c.put("/api/libraries/L1/prepared/s1", headers=O, json={**PIECE, "publish": True, "nothing_confidential": True})
    assert "Coffee" in cards() and "Kerala" in cards() and "Kochi" in cards()


def test_a_named_approver_and_changes_of_level():
    server, run, c, O, G, O2 = start("prep6")
    assert c.put("/api/team/u2", headers=O, json={"approves_prime": True}).status_code == 400  # not a preparer yet
    switched_on(c, O)
    assert c.put("/api/team/u2", headers=O2, json={"approves_prime": True}).status_code == 403
    assert c.put("/api/team/u2", headers=O, json={"sees_prime": True}).status_code == 400
    assert c.put("/api/team/u2", headers=O, json={"approves_prime": True}).status_code == 200
    ok = {**PIECE, "publish": True, "nothing_confidential": True}
    assert c.put("/api/libraries/L1/prepared/s1", headers=G, json=ok).status_code == 200
    assert c.put("/api/libraries/L1/prepared/s2", headers=G, json=ok).status_code == 403  # only their own clients
    # any other level ends it, and the naming doesn't come back on its own
    for change in ({"comments_only": True}, {"level": "manager"}, {"preparer": False, "level": "staff"}):
        assert c.put("/api/team/u2", headers=O, json={"preparer": True}).status_code == 200
        assert c.put("/api/team/u2", headers=O, json=change).status_code == 200
        them = next(x for x in c.get("/api/team", headers=O).json()["members"] if x["user_id"] == "u2")
        assert not them["preparer"] and not them["sees_prime"] and not them["approves_prime"], change
        c.put("/api/team/u2", headers=O, json={"preparer": True})
        assert c.put("/api/libraries/L1/prepared/s1", headers=G, json=ok).status_code == 403, change


def test_a_second_owners_backup_names_no_prime_client():
    import io
    import zipfile
    server, run, c, O, G, O2 = start("prep7")
    switched_on(c, O)
    c.put("/api/libraries/L1/prepared/s1", headers=G, json={**PIECE, "ask_approval": True})
    names = lambda h: zipfile.ZipFile(io.BytesIO(c.get("/api/backup", headers=h).content)).read("notices.json").decode()
    assert "Arjun" in names(O) and "Arjun" not in names(O2)
