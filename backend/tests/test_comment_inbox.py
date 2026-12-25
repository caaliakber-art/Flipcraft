# No comment goes unnoticed: one list of conversations with what waits and who is answering,
# notifications per device, tagging, and a conversation of its own for each Spots video.
import base64
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

U = "/api/public/libraries/c/comments"
FCM = "https://fcm.googleapis.com/fcm/send/"


@pytest.fixture
def world(request, monkeypatch):
    server, run = setup("inbox-" + request.node.name)
    from fastapi.testclient import TestClient
    run(server.db.users.insert_one({"id": "u3", "email": "m@example.com", "name": "Meera Rao"}))
    run(server.db.members.insert_one({"workspace_id": "1", "user_id": "u3", "role": "member", "level": "manager"}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"name": "Arjun Shah"}}))
    run(server.db.subscribers.insert_one({"id": "s2", "library_id": "L1", "name": "Bela Nair", "email": "b@example.com", "created_at": "2026-12-01"}))
    run(server.db.reels.insert_many([{"id": r, "lid": "L1", "slug": "c", "title": t, "flipbook_id": "F12", "page": 0} for r, t in (("v1", "ITC"), ("v2", "AI"))]))
    sent = []
    monkeypatch.setattr(server.push, "_send_one", lambda sub, data, private, contact: sent.append((sub["endpoint"].split("/")[-1], json.loads(data))))

    class W:
        db, c = server.db, TestClient(server.app)
        owner, gita, meera = ({"Authorization": "Bearer " + server.make_token(u, "1")} for u in ("u1", "u2", "u3"))
        arjun, bela = ({"X-Reader": server.make_reader_token(s, "L1")} for s in ("s1", "s2"))

        def post(self, who, body, **kw):
            r = self.c.post(U, headers=who, json={"flipbook_id": "F12", "page": 3, "body": body, **kw})
            assert r.status_code == 200, r.text
            return r.json()

        def on(self, who, name, path="/api/team/push"):
            return self.c.post(path, headers=who, json={"endpoint": FCM + name, "p256dh": "B" * 87, "auth": "a" * 22})

        def told(self):
            out = {k: m["title"] for k, m in sent}
            sent.clear()
            return out

        def threads(self, who):
            return {t["root"]["id"]: t for t in self.c.get("/api/libraries/L1/threads", headers=who).json()["threads"]}
    w = W()
    w.server, w.run, w.sent = server, run, sent
    return w


def test_waiting_reopens_when_the_reader_writes_again(world):
    w = world
    q = w.post(w.arjun, "Does this affect accounting?")
    assert w.threads(w.owner)[q["id"]]["state"] == "waiting"
    w.run(w.db.comments.update_one({"id": q["id"]}, {"$set": {"created_at": "2026-09-01T00:00:00"}}))
    al = w.c.get("/api/team/alerts", headers=w.owner).json()
    assert [x["id"] for x in al["items"]] == [q["id"]] and al["waiting"] == {"L1": 1}  # age doesn't hide it
    w.post(w.gita, "Yes.", parent=q["id"])
    assert w.threads(w.owner)[q["id"]]["state"] == "answered"
    w.post(w.arjun, "And for LLPs?", parent=q["id"])
    assert w.threads(w.owner)[q["id"]]["state"] == "waiting"
    d = f"/api/libraries/L1/comments/{q['id']}/done"
    assert w.c.post(d, headers=w.owner, json={}).status_code == 200
    assert w.threads(w.owner)[q["id"]]["state"] == "done"
    al = w.c.get("/api/team/alerts", headers=w.owner).json()  # dealt with, so it stays in sight but nothing waits
    assert [(x["id"], x["state"], x["past"], x["new"]) for x in al["items"]] == [(q["id"], "done", True, False)] and al["unread"] == 0 and al["waiting"] == {}
    w.post(w.arjun, "One more thing", parent=q["id"])
    assert w.threads(w.owner)[q["id"]]["state"] == "waiting"
    assert w.c.post(d, headers=w.arjun, json={}).status_code == 404


def test_approval_and_who_sees_what(world):
    w = world
    p = w.post(w.arjun, "Useful", audience="public")
    s = w.post(w.meera, "For seniors", audience="managers")
    assert w.threads(w.owner)[p["id"]]["state"] == "approve"
    assert set(w.threads(w.gita)) == set()  # neither the unapproved comment nor the managers' note
    assert w.threads(w.meera)[s["id"]]["state"] == "team"
    a = f"/api/libraries/L1/comments/{s['id']}/assign"
    assert w.c.post(a, headers=w.owner, json={"uid": "u2"}).status_code == 400  # Gita can't see it
    assert w.c.post(a, headers=w.gita, json={"uid": "u2"}).status_code == 404


def test_notifications_reach_the_right_people(world):
    w = world
    for who, n in ((w.owner, "o"), (w.gita, "g"), (w.meera, "m")):
        assert w.on(who, n).json() == {"on": True}
    assert w.on(w.arjun, "a", "/api/public/libraries/c/push").json() == {"on": True}
    w.on(w.bela, "b", "/api/public/libraries/c/push")
    assert w.told() == {k: "Notifications are on" for k in "ogmab"}  # proof it works, on the spot
    w.c.put("/api/team/u2/areas", headers=w.gita, json={"areas": ["GST"]})
    q = w.post(w.arjun, "Rent TDS?")  # an income tax page
    assert w.told() == {k: "Arjun Shah asked SDU a question" for k in "om"}
    w.c.post(f"/api/libraries/L1/comments/{q['id']}/assign", headers=w.owner, json={"uid": "u2"})
    assert w.told() == {"g": "Owner asked you to answer a comment"}
    w.post(w.gita, "Yes, at 10%", parent=q["id"])
    assert w.told() == {"a": "Gita, SDU, replied to your comment"}  # not the other reader
    # for all readers: moderators first, the rest once it is approved
    p = w.post(w.bela, "Good issue", audience="public")
    assert w.told() == {"o": "Bela Nair's comment needs your approval"}
    w.c.post(f"/api/libraries/L1/comments/{p['id']}/moderate", headers=w.owner, json={"action": "approve"})
    assert w.told() == {"m": "Bela Nair commented"}
    # an area nobody looks after goes to everyone
    w.c.put("/api/team/u1/areas", headers=w.owner, json={"areas": ["GST"]})
    w.c.put("/api/team/u3/areas", headers=w.meera, json={"areas": ["GST"]})
    w.post(w.arjun, "Another")
    assert set(w.told()) == set("ogm")
    # off, removed and erased people hear nothing
    w.c.post("/api/team/push/off", headers=w.owner, json={"endpoint": FCM + "o"})
    w.c.delete("/api/team/u2", headers=w.owner)
    w.post(w.arjun, "Again", page=1)
    assert set(w.told()) == {"m"}
    w.c.delete("/api/public/libraries/c/me", headers=w.arjun)
    assert w.run(w.db.push_subs.count_documents({"sid": "s1"})) == 0


def test_tagging(world):
    w = world
    w.on(w.gita, "g"), w.on(w.owner, "o"), w.on(w.arjun, "a", "/api/public/libraries/c/push"), w.told()
    M = "/api/public/libraries/c/mentions"
    names = lambda who, **q: [x["name"] for x in w.c.get(M, headers=who, params=q).json()]
    q = w.post(w.arjun, "Accounting impact?")
    w.told()
    assert names(w.owner, parent=q["id"]) == ["Arjun Shah", "Gita", "Meera Rao"]
    assert names(w.owner) == ["Gita", "Meera Rao"] and names(w.owner, audience="managers") == ["Meera Rao"]
    # readers can't look anyone up: not SDU's team, not each other, not someone else's conversation
    assert names(w.bela) == [] and names(w.arjun) == [] and names(w.bela, parent=q["id"]) == [] and names({}) == []
    r = w.post(w.owner, "@Arjun Shah yes. @Gita to confirm.", parent=q["id"], mentions=[f"c:{q['id']}", "s:u2", "s:u3"])
    assert r["mentions"] == ["Arjun Shah", "Gita"]  # Meera wasn't named in the text
    assert w.told() == {"a": "Owner, SDU, replied to your comment", "g": "Owner tagged you"}
    assert w.threads(w.gita)[q["id"]]["for_me"] and [x["id"] for x in w.c.get("/api/team/alerts", headers=w.gita).json()["items"]] == [q["id"]]
    w.post(w.gita, "Confirmed", parent=q["id"])
    assert not w.threads(w.gita)[q["id"]]["for_me"]
    # in a conversation all readers see, a reader is tagged by the short name shown there
    p = w.post(w.arjun, "Helpful", audience="public")
    w.c.post(f"/api/libraries/L1/comments/{p['id']}/moderate", headers=w.owner, json={"action": "approve"})
    assert names(w.bela, parent=p["id"]) == ["Arjun S."] and names(w.owner, parent=p["id"])[0] == "Arjun S."
    w.told()
    b = w.post(w.bela, "@Arjun S. agreed", parent=p["id"], mentions=[f"c:{p['id']}"])
    assert w.told() == {"o": "Bela Nair's comment needs your approval"}
    w.c.post(f"/api/libraries/L1/comments/{b['id']}/moderate", headers=w.owner, json={"action": "approve"})
    assert w.told()["a"] == "Bela N. tagged you"
    n = [x for x in w.c.get("/api/public/libraries/c/notices", headers=w.arjun).json()["items"] if x["kind"] == "mention"]
    assert len(n) == 1 and n[0]["who"] == "Bela N."


def test_each_video_has_its_own_conversation(world):
    w = world
    page = w.post(w.arjun, "On the cover", page=0)
    v1 = w.post(w.arjun, "On the first video", reel="v1", flipbook_id="", page=0)
    ids = lambda **q: [x["id"] for x in w.c.get(U, headers=w.owner, params=q).json()["comments"]]
    assert ids(flipbook_id="F12") == [page["id"]] and ids(reel="v1") == [v1["id"]] and ids(reel="v2") == []
    r = w.post(w.owner, "Thanks", parent=v1["id"], flipbook_id="")
    assert ids(reel="v1") == [v1["id"], r["id"]]
    t = w.threads(w.owner)
    assert t[v1["id"]]["place"] == "Video: ITC" and "reel=v1" in t[v1["id"]]["url"]
    assert t[page["id"]]["place"] == "December 2026, page 1"
    assert w.c.post(U, headers=w.arjun, json={"body": "x", "reel": "nope"}).status_code == 404
    c = w.post(w.arjun, "This one", page=0, about="Overseas listing")
    assert w.threads(w.owner)[c["id"]]["topic"] == "Overseas listing"


def test_notification_says_what_the_comment_is_about(world):
    w = world
    w.on(w.owner, "o"), w.sent.clear()
    w.post(w.arjun, "Does this change our books?", about="TDS on rent", quote="Rent above 50,000 a month")
    assert w.sent[0][1]["body"] == "On TDS on rent: Does this change our books?"


def test_private_replies_need_the_readers_own_sign_in(world):
    w = world
    q = w.post(w.arjun, "Private question")
    w.post(w.owner, "Private answer", parent=q["id"])
    typed = {"X-Reader": w.c.post("/api/public/libraries/c/link", json={"e": "a@example.com"}).json()["token"]}
    kinds = lambda h: {x["kind"] for x in w.c.get("/api/public/libraries/c/notices", headers=h).json()["items"]}
    assert "reply" in kinds(w.arjun) and "reply" not in kinds(typed)
    assert w.on(typed, "x", "/api/public/libraries/c/push").status_code == 403


def test_only_real_push_services(world):
    ok = world.server.push.allowed
    assert all(ok(u) for u in (FCM + "x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://sg2p.notify.windows.com/w/?token=x"))
    for bad in ("http://fcm.googleapis.com/x", "https://localhost/x", "https://evilgoogleapis.com/x", "https://fcm.googleapis.com@10.0.0.1/x", "https://fcm.googleapis.com:8443/x", "https://169.254.169.254/", "https://[x"):
        assert not ok(bad), bad
    assert world.c.post("/api/team/push", headers=world.owner, json={"endpoint": "https://10.0.0.1/x", "p256dh": "B" * 87, "auth": "a" * 22}).status_code == 400


def test_message_is_encrypted_for_the_device_and_dead_devices_are_forgotten(monkeypatch):
    server, run = setup("push-real")
    import http_ece
    import pywebpush
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    device, auth = ec.generate_private_key(ec.SECP256R1()), os.urandom(16)
    b64 = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
    pub = device.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    got = []

    class Answer:
        reason = text = ""
        headers = {}

        def __init__(self, code):
            self.status_code = code

    def post(url, data=None, headers=None, **kw):
        got.append((url, data, headers))
        return Answer(410 if url.endswith("gone") else 201)
    monkeypatch.setattr(pywebpush.requests, "post", post)
    subs = [{"endpoint": FCM + n, "keys": {"p256dh": b64(pub), "auth": b64(auth)}} for n in ("live", "gone")]
    run(server.db.push_subs.insert_many([dict(s) for s in subs]))
    assert run(server.push.send(server.db, subs, {"title": "Asha replied", "body": "₹5 lakh"}, "https://example.com")) == 1
    url, data, headers = next(g for g in got if g[0].endswith("live"))
    assert json.loads(http_ece.decrypt(data, private_key=device, auth_secret=auth))["body"] == "₹5 lakh" and b"Asha" not in data
    assert run(server.push.keys(server.db))["public"] in headers["Authorization" if "Authorization" in headers else "authorization"]
    assert run(server.db.push_subs.distinct("endpoint")) == [FCM + "live"]


def test_a_note_inside_sdu_never_reaches_the_reader(world):
    w = world
    w.on(w.gita, "g"), w.on(w.meera, "m"), w.on(w.arjun, "a", "/api/public/libraries/c/push")
    q = w.post(w.arjun, "Accounting impact?")
    w.told()
    M = "/api/public/libraries/c/mentions"
    names = [x["name"] for x in w.c.get(M, headers=w.owner, params={"parent": q["id"], "internal": True}).json()]
    assert names == ["Gita", "Meera Rao"]  # not the reader: the note is never theirs to see
    n = w.post(w.owner, "@Gita please answer this", parent=q["id"], internal=True, mentions=["s:u2", f"c:{q['id']}"])
    assert n["internal"] and n["mentions"] == ["Gita"]
    assert w.told() == {"g": "Owner tagged you"}  # nobody else, and not the reader
    seen = lambda who: [x["id"] for x in w.c.get(U, headers=who, params={"flipbook_id": "F12"}).json()["comments"]]
    assert seen(w.arjun) == [q["id"]] and seen(w.meera) == [q["id"], n["id"]]
    assert not [x for x in w.c.get("/api/public/libraries/c/notices", headers=w.arjun).json()["items"] if x["kind"] != "issue"]
    assert w.threads(w.owner)[q["id"]]["state"] == "waiting"  # the reader still has no answer
    bell = lambda who: {x["id"]: x["new"] for x in w.c.get("/api/team/alerts", headers=who).json()["items"]}
    assert bell(w.gita) == {q["id"]: True} and bell(w.meera) == {q["id"]: False}
    assert w.c.post(f"{U}/{n['id']}/helpful", headers=w.arjun).status_code == 404
    # a reader can't write one, and under a public comment it skips approval and stays inside
    assert not w.post(w.arjun, "x", parent=q["id"], internal=True)["internal"]
    p = w.post(w.owner, "For everyone", audience="public")
    i = w.post(w.gita, "Is this right?", parent=p["id"], internal=True)
    assert i["status"] == "live" and i["id"] not in seen(w.arjun) + seen({}) and i["id"] in seen(w.owner)
    pub = [x["name"] for x in w.c.get(M, headers=w.arjun, params={"parent": p["id"]}).json()]
    assert pub == ["Owner"]  # Gita's note doesn't show her as part of the conversation


def test_my_own_note_is_seen_by_nobody_else(world):
    w = world
    w.on(w.owner, "o"), w.on(w.gita, "g"), w.told()
    n = w.post(w.gita, "Check this before the call", audience="mine")
    seen = lambda who: [x["id"] for x in w.c.get(U, headers=who, params={"flipbook_id": "F12"}).json()["comments"]]
    assert seen(w.gita) == [n["id"]] and not seen(w.owner) and not seen(w.arjun) and not seen({})
    assert w.told() == {} and not w.threads(w.gita) and not w.threads(w.owner)
    assert w.c.post(U, headers=w.owner, json={"flipbook_id": "F12", "body": "x", "parent": n["id"]}).status_code == 404
    assert w.c.post(U, headers=w.arjun, json={"flipbook_id": "F12", "body": "x", "audience": "mine"}).status_code == 400


def test_a_tag_tells_only_the_person_tagged(world):
    w = world
    w.on(w.owner, "o"), w.on(w.gita, "g"), w.on(w.meera, "m"), w.told()
    t = w.post(w.gita, "@Owner is this ready?", mentions=["s:u1"])
    assert w.told() == {"o": "Gita tagged you"}
    w.post(w.owner, "@Meera Rao can you look?", parent=t["id"], mentions=["s:u3"])
    assert w.told() == {"m": "Owner tagged you"}
    w.post(w.meera, "Looks fine", parent=t["id"])
    assert w.told() == {"o": "Meera Rao replied", "g": "Meera Rao replied"}


def test_notifications_open_the_exact_comment(world):
    w = world
    w.on(w.owner, "o"), w.on(w.arjun, "a", "/api/public/libraries/c/push"), w.sent.clear()
    q = w.post(w.arjun, "Rent TDS?")
    assert w.sent[-1][1]["url"] == f"/library/c?issue=F12&page=4&talk=1&c={q['id']}&team=1"
    r = w.post(w.owner, "Yes", parent=q["id"])
    assert w.sent[-1][1]["url"] == f"/library/c?issue=F12&page=4&talk=1&c={q['id']}"
    n = [x for x in w.c.get("/api/public/libraries/c/notices", headers=w.arjun).json()["items"] if x["kind"] == "reply"]
    assert n[0]["c"] == q["id"] != r["id"]


def test_owner_finds_a_colleague_who_already_reads(world):
    w = world
    T = "/api/team/candidates"
    assert [x["email"] for x in w.c.get(T, headers=w.owner, params={"q": "bel"}).json()] == ["b@example.com"]
    assert w.c.get(T, headers=w.owner, params={"q": "b"}).json() == [] and w.c.get(T, headers=w.owner, params={"q": ".*"}).json() == []
    # colleagues' addresses are offered before anything is typed; other readers never are
    assert w.c.get(T, headers=w.owner).json() == []
    w.run(w.db.subscribers.insert_one({"id": "s8", "library_id": "L1", "name": "Anuj Verma", "email": "averma@sdu.works"}))
    w.run(w.db.subscribers.insert_one({"id": "s7", "library_id": "L1", "name": "Fake", "email": "x@notsdu.works"}))
    for q in ("", "a", "anuj", "averma", "Verma"):
        got = w.c.get(T, headers=w.owner, params={"q": q}).json()
        assert [(x["email"], x["colleague"]) for x in got if x["name"] == "Anuj Verma"] == [("averma@sdu.works", True)] and (len(q) > 1 or len(got) == 1)
    assert not w.c.get(T, headers=w.owner, params={"q": "bel"}).json()[0]["colleague"]
    assert w.c.get(T, headers=w.gita, params={"q": "bel"}).status_code == 403 and w.c.get(T, headers=w.bela, params={"q": "bel"}).status_code == 401
    uid = w.c.post("/api/team", headers=w.owner, json={"name": "Bela Nair", "email": "b@example.com"}).json()["user_id"]
    assert w.c.get(T, headers=w.owner, params={"q": "bel"}).json() == []
    q = w.post(w.arjun, "Who can help?")
    r = w.post(w.owner, "@Bela Nair please", parent=q["id"], internal=True, mentions=[f"s:{uid}"])
    assert r["mentions"] == ["Bela Nair"]
    # only the owner decides who responds for SDU, and switching someone off ends it at once
    pw = w.c.post(f"/api/team/{uid}/reset", headers=w.owner).json()["password"]
    signin = lambda: w.c.post("/api/auth/login", json={"email": "b@example.com", "password": pw})
    bela = {"Authorization": f"Bearer {signin().json()['token']}"}
    for who in (w.gita, bela):
        assert w.c.post("/api/team", headers=who, json={"name": "X", "email": "x@sdu.works"}).status_code == 403
        assert w.c.delete(f"/api/team/{uid}", headers=who).status_code == 403
    assert w.c.delete(f"/api/team/{uid}", headers=w.owner).status_code == 200
    assert signin().status_code == 401 and w.c.get("/api/team", headers=bela).status_code == 401
    assert w.run(w.db.subscribers.find_one({"id": "s2"}))


def test_someone_who_answers_comments_cannot_touch_issues(world):
    w = world
    r = w.c.post("/api/team", headers=w.owner, json={"name": "Bela Nair", "email": "b@example.com", "comments_only": True}).json()
    got = w.c.post("/api/auth/login", json={"email": "b@example.com", "password": r["password"]}).json()
    bela = {"Authorization": f"Bearer {got['token']}"}
    assert got["comments_only"] and got["library"]["slug"] == "c"
    # the comments, the bell and replying as SDU
    q = w.post(w.arjun, "Rent TDS?")
    assert [t["root"]["id"] for t in w.c.get("/api/libraries/L1/threads", headers=bela).json()["threads"]] == [q["id"]]
    assert w.c.get("/api/team/alerts", headers=bela).status_code == 200
    assert w.post(bela, "Yes, at two per cent.", parent=q["id"])["author_kind"] == "staff"
    # every request that works on an issue
    calls = [(m, rt.path) for rt in w.server.app.router.routes for m in getattr(rt, "methods", None) or [] if any(
        d.call in (w.server.require_owner, w.server.require_manager) for d in getattr(getattr(rt, "dependant", None), "dependencies", []))]
    assert len(calls) > 30
    for m, path in calls:
        assert w.c.request(m, path.replace("{lid}", "L1").replace("{fid}", "F12").replace("{sid}", "s1").replace("{rid}", "v1"), headers=bela).status_code == 403, (m, path)
    w.run(w.server.db.flipbooks.update_many({"title": {"$exists": False}}, {"$set": {"title": "Communique"}}))
    # the owner can widen it, and a team member added on the Team page is not limited
    assert w.c.get("/api/libraries/L1", headers=w.gita).status_code == 200
    assert w.c.put(f"/api/team/{r['user_id']}", headers=bela, json={"comments_only": False}).status_code == 403
    assert w.c.put(f"/api/team/{r['user_id']}", headers=w.owner, json={"comments_only": False, "level": "staff"}).status_code == 200
    assert w.c.get("/api/libraries/L1", headers=bela).status_code == 200


def test_the_same_words_twice_on_a_page_are_told_apart(world):
    w = world
    a = w.post(w.owner, "Here", quote="the rent", spot=41, audience="public")
    assert (a["quote"], a["spot"]) == ("the rent", 41)
    d = w.c.post("/api/public/libraries/c/desk", headers=w.arjun, json={"kind": "highlight", "flipbook_id": "F12", "page": 1, "quote": "the rent", "spot": 41}).json()
    assert d["spot"] == 41


def test_the_bell_keeps_answered_questions_below_waiting_ones(world):
    w = world
    old = w.post(w.arjun, "Does this affect accounting?")
    w.post(w.gita, "Yes, from April.", parent=old["id"])
    new = w.post(w.arjun, "And the audit report?")
    w.post(w.arjun, "Thanks", parent=old["id"])  # the reader wrote again, so it waits again
    bell = lambda: [(x["id"], x["state"], x["text"]) for x in w.c.get("/api/team/alerts", headers=w.owner).json()["items"]]
    assert bell() == [(old["id"], "waiting", "Thanks"), (new["id"], "waiting", "And the audit report?")]
    w.post(w.gita, "Glad to help.", parent=old["id"])
    assert bell() == [(new["id"], "waiting", "And the audit report?"), (old["id"], "answered", "Does this affect accounting?")]
