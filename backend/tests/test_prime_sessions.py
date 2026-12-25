# What the team prepared for one person reaches only that person: a session from their password, their
# personal invitation link or their own desk link. Knowing someone's email address is never enough, in an
# open library or one open by invitation, and a session from before the invitation gains nothing from it.
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_invites import PW, R, U, start  # noqa: E402


def prime(server, run, sid="s1"):
    run(server.db.subscribers.update_one({"id": sid}, {"$set": {"personal": True}}))
    run(server.db.prepared.insert_one({"library_id": "L1", "flipbook_id": "F12", "sid": sid, "status": "published",
                                       "title": "For you", "intro": "", "points": [{"head": "A", "body": "B", "page": 1}]}))
    run(server.db.team_notes.insert_one({"library_id": "L1", "flipbook_id": "F12", "sid": sid, "status": "published", "text": "A word from us"}))


def sees_prime(c, tok):
    sp = c.get(f"{U}/space", headers=R(tok)).json()
    me = c.get(f"{U}/me", headers=R(tok))
    return ("prepared" in sp or "team_note" in sp or sp.get("edition") == "personal"
            or (me.status_code == 200 and (me.json()["edition"] == "personal" or me.json()["look"] == "personal")))


def test_a_typed_email_never_opens_prime_in_an_open_library():
    server, run, c, O = start("ps-open", on=False)
    prime(server, run)
    typed = [c.post(f"{U}/reader", json={"name": "Someone", "email": "a@example.com"}).json()["token"],
             c.post(f"{U}/subscribe", json={"name": "Someone", "email": "a@example.com"}).json()["token"],
             c.post(f"{U}/link", json={"e": "a@example.com"}).json()["token"]]
    for tok in typed:
        assert not sees_prime(c, tok)
        assert c.post(f"{U}/prepared/seen", headers=R(tok)).json() == {"ok": False}  # nor marks it seen
    assert run(server.db.subscribers.find_one({"id": "s1"}))["name"] == "Arjun"
    # nor can they claim the account by choosing a password for it
    res = c.post(f"{U}/register", json={"name": "Someone", "email": "a@example.com", "password": PW})
    assert res.status_code == 409 and "Prime" not in res.json()["detail"]
    sub = run(server.db.subscribers.find_one({"id": "s1"}))
    assert sub["name"] == "Arjun" and not sub.get("password_hash")
    # the team sets a password for them and passes it on: signing in with it opens everything
    pw = c.post("/api/libraries/L1/subscribers/s1/reset", headers=O).json()["password"]
    time.sleep(1.1)  # a session from the very second of the reset never counts
    mine = c.post(f"{U}/register", json={"mode": "signin", "email": "a@example.com", "password": pw}).json()["token"]
    assert sees_prime(c, mine) and c.post(f"{U}/prepared/seen", headers=R(mine)).json() == {"ok": True}
    assert not sees_prime(c, c.post(f"{U}/reader", json={"name": "x", "email": "a@example.com"}).json()["token"])


def test_a_session_from_before_prime_or_the_invitation_ends():
    server, run, c, O = start("ps-before", on=False)
    early = c.post(f"{U}/reader", json={"name": "Asha", "email": "asha@client.com"}).json()["token"]  # typed before the client ever came
    sid = server.read_reader(early)["sid"]
    assert c.post(f"{U}/desk", headers=R(early), json={"kind": "page", "flipbook_id": "F12", "page": 1}).status_code == 200
    run(server.db.desk.delete_many({}))
    c.put(f"/api/libraries/L1/subscribers/{sid}/personal", headers=O, json={"on": True})
    for path in ("/me", "/desk", "/notices"):
        assert c.get(U + path, headers=R(early)).status_code == 401, path
    assert c.post(f"{U}/register", headers=R(early), json={"name": "Asha", "email": "asha@client.com", "password": PW}).status_code == 409
    # and the same once the library is closed and the client is invited personally
    c.put(f"/api/libraries/L1/subscribers/{sid}/personal", headers=O, json={"on": False})
    run(server.db.subscribers.update_one({"id": sid}, {"$unset": {"sessions_from": ""}}))
    assert c.get(f"{U}/me", headers=R(early)).status_code == 200
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
    code = c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Asha", "email": "asha@client.com"}).json()["link"].split("invite=")[1]
    theirs = c.post(f"{U}/invite/{code}/open").json()["token"]
    server.door_cache.clear()
    assert c.get(U, headers=R(theirs)).json()["items"]
    assert not c.get(U, headers=R(early)).json().get("items")
    assert c.get(f"{U}/me", headers=R(early)).status_code == 401


def test_an_invited_client_without_a_password_keeps_their_account():
    server, run, c, O = start("ps-invited")
    code = c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Asha", "email": "asha@client.com"}).json()["link"].split("invite=")[1]
    theirs = c.post(f"{U}/invite/{code}/open").json()["token"]
    sid = server.read_reader(theirs)["sid"]
    prime(server, run, sid)
    assert sees_prime(c, theirs)  # their own link opens it
    # a stranger who knows the address: no password, no name change, and their codes don't help
    other = c.post("/api/libraries/L1/invites/spare", headers=O, json={}).json()["codes"][0]["code"]
    for code_ in ("", other):
        res = c.post(f"{U}/register", json={"name": "Someone", "email": "asha@client.com", "password": PW, "code": code_})
        assert res.status_code in (403, 409), res.text
    sub = run(server.db.subscribers.find_one({"id": sid}))
    assert sub["name"] == "Asha" and not sub.get("password_hash")
    for path in ("/reader", "/subscribe"):
        res = c.post(U + path, json={"name": "Someone", "email": "asha@client.com"})
        assert res.status_code != 200 or not sees_prime(c, res.json()["token"])
    # from their own link they choose a password
    assert c.post(f"{U}/register", headers=R(theirs), json={"name": "Asha", "email": "asha@client.com", "password": PW}).status_code == 200


def test_saved_items_questions_and_comments_keep_an_account_theirs():
    server, run, c, O = start("ps-private", on=False)
    run(server.db.subscribers.insert_many([{"id": f"k{i}", "library_id": "L1", "name": f"K{i}", "email": f"k{i}@client.com", "created_at": "2026-12-01"} for i in range(3)]))
    run(server.db.desk.insert_one({"library_id": "L1", "sid": "k0", "id": "d1", "kind": "page"}))
    run(server.db.asks.insert_one({"library_id": "L1", "sid": "k1", "question": "What changed in GST?"}))
    run(server.db.comments.insert_one({"library_id": "L1", "sid": "k2", "id": "c1", "parent": None, "body": "Hi"}))
    for i in range(3):
        res = c.post(f"{U}/register", json={"name": "Someone", "email": f"k{i}@client.com", "password": PW})
        assert res.status_code == 409, (i, res.text)
        assert not run(server.db.subscribers.find_one({"id": f"k{i}"})).get("password_hash")


def test_a_leaders_card_needs_their_own_session():
    server, run, c, O = start("ps-leader", on=False)
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"invite_role": "leader", "invited_at": server.now_iso(), "email": "lead@sdu.works"}}))
    typed = c.post(f"{U}/reader", json={"name": "x", "email": "lead@sdu.works"}).json()["token"]
    assert c.get(f"{U}/me", headers=R(typed)).json()["look"] == "reader"
    assert c.post(f"{U}/register", json={"name": "x", "email": "lead@sdu.works", "password": PW}).status_code == 409


def test_a_device_link_is_no_stronger_than_its_session():
    server, run, c, O = start("ps-device", on=False)
    typed = c.post(f"{U}/reader", json={"name": "Asha", "email": "asha@client.com"}).json()["token"]  # an address nobody knew yet
    sid = server.read_reader(typed)["sid"]
    k = c.post(f"{U}/desk/device", headers=R(typed)).json()["k"]
    prime(server, run, sid)
    moved = c.post(f"{U}/handoff", json={"k": k})
    assert moved.status_code == 400 or not sees_prime(c, moved.json()["token"])
    later = c.post(f"{U}/reader", json={"name": "Asha", "email": "asha2@client.com"}).json()["token"]
    sid2 = server.read_reader(later)["sid"]
    prime(server, run, sid2)
    run(server.db.subscribers.update_one({"id": sid2}, {"$unset": {"sessions_from": ""}}))
    k2 = c.post(f"{U}/desk/device", headers=R(later)).json()["k"]
    assert not sees_prime(c, c.post(f"{U}/handoff", json={"k": k2}).json()["token"])
    # a sign-in link mailed to the address proves it
    mailed = server.make_handoff(sid2, "L1", 30)
    tok = c.post(f"{U}/handoff", json={"k": mailed}).json()["token"]
    assert sees_prime(c, tok)
    k3 = c.post(f"{U}/desk/device", headers=R(tok)).json()["k"]
    assert sees_prime(c, c.post(f"{U}/handoff", json={"k": k3}).json()["token"])  # and their other device after it


def test_a_password_chosen_before_prime_is_not_proof():
    server, run, c, O = start("ps-prereg", on=False)
    tok = c.post(f"{U}/register", json={"name": "Asha", "email": "asha@client.com", "password": PW}).json()["token"]
    sid = server.read_reader(tok)["sid"]
    prime(server, run, sid)
    assert c.put(f"/api/libraries/L1/subscribers/{sid}/personal", headers=O, json={"on": True}).json()["proven"] is False
    again = c.post(f"{U}/register", json={"mode": "signin", "email": "asha@client.com", "password": PW}).json()["token"]
    assert not sees_prime(c, tok) and not sees_prime(c, again)
    # their personal invitation link from the team proves it, and the password counts from then on
    c.put("/api/libraries/L1/invites", headers=O, json={"on": True})
    code = c.post("/api/libraries/L1/invites/guest", headers=O, json={"name": "Asha", "email": "asha@client.com"}).json()["link"].split("invite=")[1]
    assert c.post(f"{U}/invite/{code}/open").status_code == 409  # they already have a password
    assert not run(server.db.subscribers.find_one({"id": sid})).get("proven_from")
    # a sign-in email opens it for whoever holds that mailbox, but the password chosen before it stays unproven
    assert sees_prime(c, c.post(f"{U}/handoff", json={"k": server.make_handoff(sid, "L1", 30)}).json()["token"])
    assert not sees_prime(c, c.post(f"{U}/register", json={"mode": "signin", "email": "asha@client.com", "password": PW}).json()["token"])
    # the team resets the password and hands it over: only then, and only with the new password
    pw = c.post(f"/api/libraries/L1/subscribers/{sid}/reset", headers=O).json()["password"]
    time.sleep(1.1)  # a session from the very second of the reset never counts
    server.door_cache.clear()
    assert not sees_prime(c, again)
    assert c.post(f"{U}/register", json={"mode": "signin", "email": "asha@client.com", "password": PW}).status_code == 401
    assert sees_prime(c, c.post(f"{U}/register", json={"mode": "signin", "email": "asha@client.com", "password": pw}).json()["token"])
