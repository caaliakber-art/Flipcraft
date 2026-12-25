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
    assert join(c, lead, "x@client.com").status_code == 403           # colleagues only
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
