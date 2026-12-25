# Owners are called back for few, real milestones, and told when someone asks for something.
from test_comment_inbox import world  # noqa: F401


def visit(w, fid, names, pages=(0,)):
    w.run(w.db.visitors.insert_many([{"flipbook_id": fid, "visitor": n, "pages": list(pages)} for n in names]))


def check(w):
    return w.run(w.server.check_milestones(w.run(w.db.libraries.find_one({"id": "L1"}, {"_id": 0}))))


def alerts(w, who):
    return w.c.get("/api/team/alerts", headers=who).json()


def test_milestones_are_told_once_to_owners(world):  # noqa: F811
    w = world
    w.on(w.owner, "o"), w.on(w.meera, "m"), w.told()
    visit(w, "F12", [f"v{i}" for i in range(30)])
    assert check(w) == [] and w.told() == {}  # where it stood when this began is noted, not announced
    ins = w.c.get("/api/libraries/L1/insights", headers=w.owner).json()
    assert ins["people"] == 30 and ins["milestones"]["recent"][0]["title"] == "25 people have read the Communique"
    assert ins["milestones"]["next"] == {"title": "50 people have read the Communique", "now": 30, "target": 50}
    visit(w, "F12", [f"w{i}" for i in range(75)])  # passes 50 and 100 at once: one message, for the higher
    assert check(w) == ["100 people have read the Communique"]
    assert w.sent[0][1]["url"] == "/libraries/L1?tab=stats"
    assert w.told() == {"o": "100 people have read the Communique"}  # the owner, not the manager
    assert check(w) == [] and w.told() == {}
    a = alerts(w, w.owner)
    assert a["news"][0]["kind"] == "milestone" and a["news"][0]["new"] and a["unread"] == 1 and a["owner"]
    assert alerts(w, w.meera)["news"] == []
    w.c.post("/api/team/alerts/seen", headers=w.owner)
    assert alerts(w, w.owner)["unread"] == 0


def test_best_read_and_finished(world):  # noqa: F811
    w = world
    w.run(w.db.libraries.update_one({"id": "L1"}, {"$push": {"items": {"flipbook_id": "F11", "label": "November 2026", "date": "2026-11"}}}))
    w.run(w.db.flipbooks.insert_one({"id": "F11", "owner_hash": "ws:1", "toc": [], "page_count": 6, "is_deleted": False, "status": "ready"}))
    visit(w, "F11", [f"n{i}" for i in range(12)])
    check(w)
    visit(w, "F12", [f"n{i}" for i in range(12)] + ["z"], pages=range(5))
    news = check(w)
    assert news == ["10 readers have come back for another issue", "10 readers finished the December 2026 issue",
                    "December 2026 is now the best-read issue, ahead of November 2026"]


def test_requests_reach_the_owner(world, monkeypatch):  # noqa: F811
    w = world
    w.on(w.owner, "o"), w.on(w.gita, "g"), w.told()
    ask = lambda **kw: w.c.post("/api/public/libraries/c/subscribe", json={"name": "Priya", "email": "p@example.com", "organisation": "Acme", **kw})
    ask()
    assert w.told() == {}  # a plain sign-up is not a request
    ask(wants_credentials=True)
    assert w.sent[0][1]["body"] == "Acme · p@example.com. Nothing has been sent to them yet."
    assert w.told() == {"o": "Priya asked for SDU's credentials"}
    ask(wants_credentials=True)
    assert w.told() == {}  # the same request twice
    w.run(w.db.subscribers.update_one({"email": "p@example.com"}, {"$set": {"status": "contacted"}}))
    ask(source="ask")
    assert w.told() == {"o": "Priya asked to talk to SDU"}
    sub = w.run(w.db.subscribers.find_one({"email": "p@example.com"}))
    assert sub["status"] == "new"
    assert len(alerts(w, w.owner)["news"]) == 2 and alerts(w, w.gita)["news"] == []
    w.run(w.server.erase_reader("L1", sub["id"]))
    assert alerts(w, w.owner)["news"] == []


def test_login_requests_reach_those_who_can_open_them(world, monkeypatch):  # noqa: F811
    w = world
    monkeypatch.setattr(w.server, "DEMO_ACCOUNTS", {"o@example.com"})
    w.on(w.owner, "o"), w.on(w.gita, "g"), w.told()
    assert w.c.post("/api/auth/request-access", json={"name": "Ravi", "email": "R@example.com", "organisation": "Acme"}).json() == {"ok": True}
    assert w.told() == {"o": "Ravi asked for a login"}
    rid = w.c.get("/api/admin/requests", headers=w.owner).json()[0]["id"]
    assert alerts(w, w.owner)["news"][0]["body"] == "Acme · r@example.com"
    w.c.delete(f"/api/admin/requests/{rid}", headers=w.owner)
    assert alerts(w, w.owner)["news"] == []
