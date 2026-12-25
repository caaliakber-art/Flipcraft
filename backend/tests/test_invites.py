# Reading by invitation: off changes nothing; on, nobody already in is locked out, every other
# reader address stays shut, a code works once, and a shared link opens only its own item.
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

U = "/api/public/libraries/c"
PW = "longpassword"


def start(name, on=True, **cfg):
    server, run = setup(name)
    from fastapi.testclient import TestClient
    server.door_cache.clear(), server.library_cache.clear(), server.reels_cache.clear()

    async def text(t, title, section, firm):
        return {"headline": title, "summary": "In short.", "model": "x"}
    server.lens_mod.write_share = text
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026", "sound": True}}))
    d = server.db
    run(d.reels.insert_many([{"id": "R1", "lid": "L1", "slug": "c", "title": "In 60 seconds", "video": "v1"}, {"id": "R2", "lid": "L1", "slug": "c", "title": "Other", "video": "v2"}]))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    if on:
        assert c.put("/api/libraries/L1/invites", headers=O, json={"on": True, **cfg}).status_code == 200
    return server, run, c, O


def join(c, code="", email="meera@sdu.works", **kw):
    return c.post(f"{U}/register", json={"name": "Meera Rao", "email": email, "password": PW, "code": code}, **kw)


def spare(c, O, **kw):
    return c.post("/api/libraries/L1/invites/spare", headers=O, json=kw).json()["codes"][0]["code"]


def R(tok):
    return {"X-Reader": tok}


def test_off_by_default_changes_nothing():
    server, run, c, O = start("inv-off", on=False)
    lib = c.get(U).json()
    assert lib["invite_only"] is False and lib["items"]
    assert c.get("/api/flipbooks/F12").status_code == 200 and c.get(f"{U}/reels").status_code == 200
    r = join(c, email="x@client.com")
    assert r.status_code == 200
    assert c.get(f"{U}/invites", headers=R(r.json()["token"])).json() == {"codes": []}


def test_every_reader_address_is_shut_without_an_invitation():
    server, run, c, O = start("inv-door")
    lib = c.get(U).json()
    assert lib["locked"] and lib["items"] == [] and "public_fid" not in lib
    assert c.get("/api/flipbooks/F12").status_code == 401
    # walks the real routes, so an address added later is covered too
    shut = 0
    for r in server.app.routes:
        p = getattr(r, "path", "")
        if not p.startswith(server.PUBLIC_LIB) or p[len(server.PUBLIC_LIB):] in server.DOOR_OPEN:
            continue
        for m in r.methods - {"HEAD"}:
            res = c.request(m, p.replace("{slug}", "c").replace("{fid}", "F12"), json={}, params={"flipbook_id": "F12", "page": 1, "industry": "Mining and metals"})
            assert (res.status_code, res.json()["detail"]) == (401, "invite_only"), (m, p, res.text)
            shut += 1
    assert shut > 20
    # a typed address, known or not, is no way round it
    assert c.post(f"{U}/link", json={"e": "new@client.com"}).json()["token"] is None
    assert join(c).status_code == 403
    # a colleague signed in to the dashboard reads on; one taken off the team doesn't
    assert c.get(U, headers=O).json()["items"] and c.get(f"{U}/reels", headers=O).status_code == 200
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    assert c.get(f"{U}/reels", headers=G).status_code == 200
    run(server.db.members.delete_one({"user_id": "u2"}))
    assert c.get(f"{U}/reels", headers=G).status_code == 401 and c.get("/api/flipbooks/F12", headers={**G}).status_code in (200, 401)


def test_people_already_in_stay_in():
    server, run, c, O = start("inv-keep", on=False)
    tok = join(c, email="cfo@client.com").json()["token"]
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
    assert c.get(U, headers=R(tok)).json()["items"] and c.get("/api/flipbooks/F12", headers=R(tok)).status_code == 200
    s1 = c.post(f"{U}/link", json={"e": "a@example.com"}).json()["token"]  # on the list, never set a password
    assert c.get(U, headers=R(s1)).json()["items"]
    typed = c.post(f"{U}/link", json={"e": "cfo@client.com"}).json()["token"]  # someone typing a registered reader's address
    assert c.get(U, headers=R(typed)).json()["locked"]
    back = c.post(f"{U}/register", json={"mode": "signin", "email": "cfo@client.com", "password": PW})
    assert c.get(U, headers=R(back.json()["token"])).json()["items"]
    # the narrower choice: only people who registered with a password
    c.put("/api/libraries/L1/invites", headers=O, json={"keep": "registered"})
    assert c.get(U, headers=R(s1)).json()["locked"] and c.get(U, headers=R(tok)).json()["items"]
    # stopping one person
    sid = run(server.db.subscribers.find_one({"email": "cfo@client.com"}))["id"]
    c.put(f"/api/libraries/L1/invites/people/{sid}", headers=O, json={"access": False})
    assert c.get(U, headers=R(tok)).json()["locked"]
    c.put(f"/api/libraries/L1/invites/people/{sid}", headers=O, json={"access": True})
    assert c.get(U, headers=R(tok)).json()["items"]


def test_a_code_works_once_for_a_colleague_and_passes_codes_on():
    server, run, c, O = start("inv-code")
    lead = spare(c, O, leader=True)
    out = join(c, lead, "x@client.com")                               # colleagues only, and the code isn't used up
    assert out.status_code == 403 and "colleagues only" in out.json()["detail"]
    assert c.get(U).json()["domain"] == "sdu.works"
    assert c.get(f"{U}/invite/{lead}").json()["guest"] is False       # looking doesn't use it up
    tok = join(c, lead.lower().replace("-", " ")).json()["token"]     # typed any way
    assert c.get(U, headers=R(tok)).json()["items"]
    assert join(c, lead, "b@sdu.works").status_code == 403            # once
    codes = c.get(f"{U}/invites", headers=R(tok)).json()["codes"]
    assert len(codes) == 3 and all(x["state"] == "open" for x in codes)
    t2 = join(c, codes[0]["code"], "ravi@sdu.works").json()["token"]
    assert len(c.get(f"{U}/invites", headers=R(t2)).json()["codes"]) == 2
    mine = c.get(f"{U}/invites", headers=R(tok)).json()["codes"]
    assert [x["state"] for x in mine] == ["used", "open", "open"] and mine[0]["who"] == "Meera Rao"
    b = c.get("/api/libraries/L1/invites", headers=O).json()
    p = {x["email"]: x for x in b["people"]}
    assert p["ravi@sdu.works"]["by"] == p["meera@sdu.works"]["id"] and p["meera@sdu.works"]["by"] == "u:u1"
    assert p["meera@sdu.works"]["joined"] == 1 and p["meera@sdu.works"]["leader"]
    # a colleague the owner stopped can't come back on another colleague's code
    c.put(f"/api/libraries/L1/invites/people/{p['ravi@sdu.works']['id']}", headers=O, json={"access": False})
    assert c.post(f"{U}/invite", headers=R(t2), json={"code": codes[1]["code"]}).status_code == 403
    assert c.post(f"{U}/invite", headers=R(t2), json={"code": spare(c, O)}).status_code == 200


def test_two_people_pressing_at_once_get_one_place():
    server, run, c, O = start("inv-race")
    code = spare(c, O)
    inv = run(server.db.invites.find_one({"code": server.invites.tidy(code)}))
    run(server.claim_invite(inv, "p1"))
    import pytest
    with pytest.raises(server.HTTPException):
        run(server.claim_invite(inv, "p2"))
    assert run(server.db.invites.find_one({"id": inv["id"]}))["used_by"] == "p1"


def test_unused_codes_come_back_to_the_owner():
    server, run, c, O = start("inv-expire", on=False)
    # made two weeks before the launch: the clock hasn't started
    code = spare(c, O, leader=True)
    old = (datetime.now(timezone.utc) - timedelta(days=14)).isoformat()
    run(server.db.invites.update_many({}, {"$set": {"created_at": old}}))
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True, "spare": 1})
    assert c.post("/api/libraries/L1/invites/spare", headers=O, json={}).status_code == 400  # the one spare is out
    tok = join(c, code).json()["token"]
    late = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
    run(server.db.invites.update_many({"kind": "member"}, {"$set": {"created_at": late}}))
    run(server.db.libraries.update_one({"id": "L1"}, {"$set": {"invite_since": late}}))
    server.door_cache.clear()
    assert c.get(f"{U}/invites", headers=R(tok)).json()["codes"] == []
    b = c.get("/api/libraries/L1/invites", headers=O).json()
    assert b["spare"] == {"left": 3, "back": 3}
    assert join(c, spare(c, O), "new@sdu.works").status_code == 200


def test_a_client_is_invited_personally():
    server, run, c, O = start("inv-guest")
    g = c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Asha Rao", "email": "Asha@client.com"}).json()
    code = g["link"].split("invite=")[1]
    assert c.get(f"{U}/invite/{code}").json() == {"code": code, "guest": True, "name": "Asha Rao", "by": "Owner"}
    first = c.post(f"{U}/invite/{code}/open").json()["token"]
    assert c.get(U, headers=R(first)).json()["items"]
    assert c.get(f"{U}/me", headers=R(first)).json()["own"] is True
    second = c.post(f"{U}/invite/{code}/open").json()["token"]        # their laptop
    assert c.get(U, headers=R(second)).json()["items"] and c.get(f"{U}/me", headers=R(second)).json()["own"] is False
    assert c.post(f"{U}/invite/{code}/open").status_code == 200
    assert c.post(f"{U}/invite/{code}/open").status_code == 404       # forwarded round the office
    assert c.get(f"{U}/invites", headers=R(first)).json()["codes"] == []  # clients aren't asked to recruit
    # a colleague's code doesn't open without joining
    assert c.post(f"{U}/invite/{spare(c, O)}/open").status_code == 404


def test_a_shared_link_opens_one_thing():
    server, run, c, O = start("inv-share", on=False)
    old = c.post(f"{U}/short", json={"reel": "R1"}).json()["code"]    # sent before the switch
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
    page = c.get(f"/s/{old}/w").text
    assert f"s={old}" in page
    v = c.get(f"{U}/shared/{old}").json()
    assert v["kind"] == "video" and v["video"]["id"] == "R1" and "flipbook_id" not in v["video"]
    assert c.get(f"{U}/reels").status_code == 401
    card = c.post(f"{U}/short", headers=O, json={"issue": "F12", "h": 1}).json()["code"]
    s = c.get(f"{U}/shared/{card}").json()
    assert s["kind"] == "card" and s["card"]["headline"] == "TDS on rent" and s["card"]["summary"]
    issue = c.post(f"{U}/short", headers=O, json={"issue": "F12"}).json()["code"]
    s = c.get(f"{U}/shared/{issue}").json()
    assert s["kind"] == "issue" and s["issue"]["sections"] == ["GST", "Income tax"]
    assert c.post(f"{U}/short", json={"issue": "F12", "h": 0}).status_code == 401  # visitors can't make their own
    assert c.get(f"{U}/shared/nope").status_code == 404
    # a long link from before short ones: still opens its own item; previews don't make codes
    n = run(server.db.shortlinks.count_documents({}))
    assert "&s=" not in c.get("/api/share/c?issue=F12&h=0", headers={"User-Agent": "WhatsApp/2"}).text
    assert run(server.db.shortlinks.count_documents({})) == n
    assert "s=" in c.get("/api/share/c?issue=F12&h=0").text


def test_asking_for_an_invitation_reaches_the_owner():
    server, run, c, O = start("inv-ask")
    assert c.post(f"{U}/invite-request", json={"name": "Dev", "email": "dev@client.com", "knows": "Ali"}).status_code == 200
    b = c.get("/api/libraries/L1/invites", headers=O).json()
    assert [r["name"] for r in b["requests"]] == ["Dev"]
    assert run(server.db.notices.find_one({"kind": "invite"}))["title"] == "Dev asked to be invited"
    c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Dev", "email": "dev@client.com"})
    assert c.get("/api/libraries/L1/invites", headers=O).json()["requests"] == []


def test_only_the_owner_switches_and_hands_out():
    server, run, c, O = start("inv-roles", on=False)
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    assert c.get("/api/libraries/L1/invites", headers=G).status_code == 403
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "manager"}}))
    assert c.get("/api/libraries/L1/invites", headers=G).status_code == 200
    assert c.post("/api/libraries/L1/invites/guest", headers=G, json={"name": "A", "email": "a@b.com"}).status_code == 200
    assert c.put("/api/libraries/L1/invites", headers=G, json={"on": True}).status_code == 403
    assert c.post("/api/libraries/L1/invites/spare", headers=G, json={}).status_code == 403


def test_badges_are_words_for_colleagues_only():
    server, run, c, O = start("inv-badges")
    tok = join(c, spare(c, O, leader=True)).json()["token"]
    me = lambda: c.get(f"{U}/me", headers=R(tok)).json()["badges"]
    assert me() == ["Early member"]
    for i, x in enumerate(c.get(f"{U}/invites", headers=R(tok)).json()["codes"][:2]):
        join(c, x["code"], f"n{i}@sdu.works")
    sid = run(server.db.subscribers.find_one({"email": "meera@sdu.works"}))["id"]
    run(server.db.comments.insert_one({"id": "c1", "library_id": "L1", "flipbook_id": "F12", "page": 1, "body": "Note", "audience": "public", "status": "live", "parent": None,
                                       "author_kind": "reader", "author_name": "Meera Rao", "sid": sid, "created_at": server.now_iso(), "helpful_by": ["s:u1", "r:a", "r:b"]}))
    assert me() == ["Early member", "Connector", "Helpful voice"]
    out = c.get(f"{U}/comments", headers=O, params={"flipbook_id": "F12"}).json()["comments"][0]
    assert out["author_badges"] == ["Early member", "Connector", "Helpful voice"]
    g = c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Asha", "email": "asha@client.com"}).json()
    t = c.post(f"{U}/invite/{g['code']}/open").json()["token"]
    assert c.get(f"{U}/me", headers=R(t)).json()["badges"] == []


def test_a_whole_office_can_join_from_one_address():
    server, run, c, O = start("inv-office", spare=60)
    codes = [x["code"] for x in c.post("/api/libraries/L1/invites/spare", headers=O, json={"n": 45}).json()["codes"]]
    server.bcrypt.gensalt, keep = (lambda f=server.bcrypt.gensalt: f(4)), server.bcrypt.gensalt
    try:
        assert all(join(c, x, f"p{i}@sdu.works").status_code == 200 for i, x in enumerate(codes))
    finally:
        server.bcrypt.gensalt = keep


def leaders(c, O, text):
    return c.post("/api/libraries/L1/invites/leaders", headers=O, json={"people": text}).json()


def lead_code(c, O, email):
    return next(m for m in c.get("/api/libraries/L1/invites", headers=O).json()["mine"] if m["kind"] == "lead" and m["email"] == email)


def test_a_pasted_list_is_read_however_it_was_copied():
    import invites
    people, lost = invites.read_people("1. Meera Rao, Meera@sdu.works\nRavi Menon\travi@sdu.works\nAsha Pai <asha@sdu.works>; Dev N <dev@sdu.works>\nkiran.das@sdu.works\njo@sdu.works Jo Paul\nNo Email\n\n")
    assert people == [("Meera Rao", "meera@sdu.works"), ("Ravi Menon", "ravi@sdu.works"), ("Asha Pai", "asha@sdu.works"), ("Dev N", "dev@sdu.works"),
                      ("Kiran Das", "kiran.das@sdu.works"), ("Jo Paul", "jo@sdu.works")]
    assert lost == ["No Email"]


def test_a_leader_only_chooses_a_password():
    for on in (False, True):  # the links work before invitations are switched on, and after
        server, run, c, O = start(f"inv-lead-{on}", on=on)
        r = leaders(c, O, "Meera Rao, meera@sdu.works\nOutside, x@client.com\nnobody")
        assert r == {"links": 1, "ready": 0, "skipped": ["nobody", "x@client.com"]}
        m = lead_code(c, O, "meera@sdu.works")
        assert m["link"].endswith("&set=1")
        # the address alone gets nobody in: not by registering, by a colleague's code, or by the mailing link
        assert join(c).status_code == 409 and join(c, spare(c, O)).status_code == 409
        assert join(c, m["code"], "other@sdu.works").status_code == 403
        typed = c.post(f"{U}/link", json={"e": "meera@sdu.works"}).json()["token"]
        assert bool(typed) is not on
        look = c.get(f"{U}/invite/{m['code']}").json()
        assert look["lead"] and not look["done"] and (look["name"], look["email"]) == ("Meera Rao", "meera@sdu.works")
        leaders(c, O, "Meera S Rao, meera@sdu.works")                 # pasted again: the link already sent still works
        tok = c.post(f"{U}/invite/{m['code']}/password", json={"password": PW}).json()["token"]
        assert c.get(U, headers=R(tok)).json()["items"]
        me = c.get(f"{U}/me", headers=R(tok)).json()
        assert me["own"] and me["has_password"] and me["name"] == "Meera S Rao"
        assert c.post(f"{U}/invite/{m['code']}/password", json={"password": "anotherpass"}).status_code == 409
        assert c.get(f"{U}/invite/{m['code']}").json()["done"] is True
        assert c.post(f"{U}/register", json={"mode": "signin", "email": "meera@sdu.works", "password": PW}).status_code == 200
        if not on:
            c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
        assert len(c.get(f"{U}/invites", headers=R(tok)).json()["codes"]) == 3
        p = next(x for x in c.get("/api/libraries/L1/invites", headers=O).json()["people"] if x["email"] == "meera@sdu.works")
        assert p["leader"] and p["in"]


def test_a_leader_already_registered_joins_the_group_at_once():
    server, run, c, O = start("inv-lead-old", on=False)
    tok = join(c).json()["token"]
    assert leaders(c, O, "Meera Rao, meera@sdu.works") == {"links": 0, "ready": 1, "skipped": []}
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
    assert len(c.get(f"{U}/invites", headers=R(tok)).json()["codes"]) == 3
    # a withdrawn link stops working and frees the address
    leaders(c, O, "Ravi, ravi@sdu.works")
    m = lead_code(c, O, "ravi@sdu.works")
    c.delete(f"/api/libraries/L1/invites/{m['id']}", headers=O)
    assert c.post(f"{U}/invite/{m['code']}/password", json={"password": PW}).status_code == 404
    assert join(c, spare(c, O), "ravi@sdu.works").status_code == 200
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    assert c.post("/api/libraries/L1/invites/leaders", headers=G, json={"people": "A, a@sdu.works"}).status_code == 403


def test_ask_has_a_monthly_share_except_for_the_leadership_group():
    server, run, c, O = start("inv-ask-limit", on=False)

    async def answer(**kw):
        return {"answer": "Yes.", "sources": [], "covered": True, "handover": False}

    async def plan(ohash):
        return {"ai_search": True}
    keep = server.ask_mod.ask, server.ask_mod.key, server.workspace_plan
    server.ask_mod.ask, server.ask_mod.key, server.workspace_plan = answer, (lambda: "k"), plan
    try:
        ask = lambda tok, h={}: c.post(f"{U}/ask", headers={**(R(tok) if tok else {}), **h}, json={"question": "What changed in GST?"})
        old = join(c, email="cfo@client.com").json()["token"]          # on the readers list before the switch
        assert all("left" not in ask(old).json() for _ in range(3))    # nothing changes until then
        leaders(c, O, "Meera Rao, meera@sdu.works")
        lead = c.post(f"{U}/invite/{lead_code(c, O, 'meera@sdu.works')['code']}/password", json={"password": PW}).json()["token"]
        c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
        assert [ask(old).json()["left"] for _ in range(10)] == list(range(9, -1, -1))
        over = ask(old)
        assert over.status_code == 429 and "this month" in over.json()["detail"]
        assert all(ask(lead).status_code == 200 for _ in range(25))    # past the monthly and the hourly numbers
        assert all(ask("", O).status_code == 200 for _ in range(5))    # the owner, reading from the dashboard
        # a Personal edition reader has more; the owner can change both numbers
        run(server.db.subscribers.update_one({"email": "cfo@client.com"}, {"$set": {"personal": True}}))
        assert ask(old).json()["left"] == 39
        c.put("/api/libraries/L1/invites", headers=O, json={"ask_personal": 11})
        assert ask(old).status_code == 429
        # last month's questions don't count
        run(server.db.asks.update_many({}, {"$set": {"created_at": "2020-01-01T00:00:00+00:00"}}))
        assert ask(old).status_code == 200
        # out of the group, the ordinary share applies
        sid = run(server.db.subscribers.find_one({"email": "meera@sdu.works"}))["id"]
        c.put(f"/api/libraries/L1/invites/people/{sid}", headers=O, json={"leader": False})
        run(server.db.hits.delete_many({}))  # an hour later
        assert ask(lead).json()["left"] == 9
    finally:
        server.ask_mod.ask, server.ask_mod.key, server.workspace_plan = keep


def test_the_month_turns_in_india():
    import invites
    since, opens = invites.ask_window({}, datetime(2026, 12, 31, 19, 0, tzinfo=timezone.utc))  # 00:30 on 1 January in India
    assert since == "2026-12-31T18:30:00+00:00" and (opens.day, opens.month) == (1, 2)


def test_a_busy_day_alerts_the_owner_instead_of_stopping_readers():
    server, run, c, O = start("ask-total", on=False)
    refuse = {"on": False}

    async def answer(**kw):
        if refuse["on"]:
            raise server.ask_mod.AskError(429, server.ask_mod.RESTING, used_up=True)
        return {"answer": "Yes.", "sources": [], "covered": True, "handover": False}

    async def plan(ohash):
        return {"ai_search": True}
    keep = server.ask_mod.ask, server.ask_mod.key, server.workspace_plan
    server.ask_mod.ask, server.ask_mod.key, server.workspace_plan = answer, (lambda: "k"), plan
    try:
        T = "/api/libraries/L1/ask-total"
        G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
        assert c.get(T, headers=O).json() == {"total": 400, "today": 0, "stops_at": 1200, "google_stopped": False}
        assert c.put(T, headers=G, json={"total": 99}).status_code == 403
        c.put(T, headers=O, json={"total": 10})
        tok = join(c, email="cfo@client.com").json()["token"]

        def ask(n=1):
            for _ in range(n):
                run(server.db.hits.delete_many({}))
                r = c.post(f"{U}/ask", headers=R(tok), json={"question": "What changed in GST?"})
            return r
        news = lambda: [x["title"] for x in run(server.db.notices.find({"kind": "ask"}).sort("at", 1).to_list(20))]
        ask(7)
        assert news() == []
        ask(3)
        assert news() == ["Ask SDU is busy: 8 of 10 questions today", "Ask SDU has reached your 10 questions for today"]
        assert ask(5).status_code == 200 and len(news()) == 2           # readers carry on; each alert comes once
        assert [x["kind"] for x in c.get("/api/team/alerts", headers=O).json()["news"]][:2] == ["ask", "ask"]
        ask(15)
        assert ask().status_code == 429                                 # the far guard
        c.put(T, headers=O, json={"total": 100})
        assert ask().status_code == 200                                 # raising the total works at once
        refuse["on"] = True
        r = ask(2)
        assert r.status_code == 429 and "resting" in r.json()["detail"]
        assert news()[2:] == ["Google has stopped answering Ask SDU for today"]
        assert c.get(T, headers=O).json()["google_stopped"] is True
    finally:
        server.ask_mod.ask, server.ask_mod.key, server.workspace_plan = keep


def test_google_out_for_the_day_is_told_from_busy_for_a_minute(monkeypatch):
    import asyncio
    import ask
    import httpx
    import pytest
    said = {}

    class Client:
        def __init__(self, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, **kw): return httpx.Response(429, text=said["t"])
    monkeypatch.setattr(ask.httpx, "AsyncClient", Client)
    monkeypatch.setattr(ask, "key", lambda: "k")
    go = lambda: asyncio.run(ask.ask(question="GST?", history=[], pages=[], meta={}, firm="SDU", short="SDU", title="C"))
    for text, gone in (("quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier", True), ("quotaId: GenerateRequestsPerMinutePerProjectPerModel-FreeTier", False),
                       ("Your project has exceeded its monthly spending cap.", True)):
        said["t"] = text
        with pytest.raises(ask.AskError) as e:
            go()
        assert e.value.used_up is gone and ("resting" in e.value.message) is gone
