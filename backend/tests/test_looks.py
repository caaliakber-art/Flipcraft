# Each reader group's own profile look: who gets which, and that nobody else is told.
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from test_invites import PW, R, U, join, leaders, start  # noqa: E402


def look(c, tok):
    return c.get(f"{U}/me", headers=R(tok)).json()["look"]


def test_each_group_has_its_own_look():
    server, run, c, O = start("looks", on=False)
    client, colleague = join(c, email="cfo@client.com").json()["token"], join(c).json()["token"]
    run(server.db.subscribers.update_many({}, {"$set": {"proven_from": 1}}))  # shown to be who they are (their personal link, say)
    assert (look(c, client), look(c, colleague)) == ("reader", "colleague")

    def set_(email, **kw):
        run(server.db.subscribers.update_one({"email": email}, {"$set": kw}))
    set_("cfo@client.com", personal=True)
    assert look(c, client) == "personal"
    # in two groups: the Personal edition shows over the colleague's look, the leader's over both
    set_("meera@sdu.works", personal=True)
    assert look(c, colleague) == "personal"
    leaders(c, O, "Meera Rao, meera@sdu.works")
    me = c.get(f"{U}/me", headers=R(colleague)).json()
    assert me["look"] == "leader" and me["edition"] == "personal" and me["since"]
    # saving the profile keeps the look and the badges
    saved = c.put(f"{U}/me", headers=R(colleague), json={"designation": "Director"}).json()
    assert saved["look"] == "leader" and saved["badges"] == me["badges"] and saved["designation"] == "Director"
    # a client never has the leader's look, whatever the record says
    set_("cfo@client.com", personal=False, invite_role="leader")
    assert look(c, client) == "reader"


def test_a_look_is_told_only_to_its_owner():
    server, run, c, O = start("looks-private", on=False)
    c.post(f"{U}/register", json={"name": "Asha Nair", "email": "asha@client.com", "password": PW})
    sub = run(server.db.subscribers.find_one({"email": "asha@client.com"}))
    run(server.db.subscribers.update_one({"id": sub["id"]}, {"$set": {"personal": True}}))
    run(server.db.comments.insert_one({"id": "c1", "library_id": "L1", "flipbook_id": "F12", "page": 1, "body": "Note", "audience": "public", "status": "live", "parent": None,
                                       "author_kind": "reader", "author_name": "Asha Nair", "sid": sub["id"], "created_at": server.now_iso(), "helpful_by": []}))
    # a forwarded email link recognises the address but is not the reader
    typed = c.post(f"{U}/link", json={"e": "asha@client.com"}).json()["token"]
    assert look(c, typed) == "reader"
    other = join(c, email="other@client.com").json()["token"]
    seen = c.get(f"{U}/comments", headers=R(other), params={"flipbook_id": "F12"}).json()["comments"]
    assert len(seen) == 1 and "look" not in seen[0] and "personal" not in str(seen[0]).lower()
