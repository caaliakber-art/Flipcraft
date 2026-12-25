# Labels readers see instead of counts: each one needs several different readers from
# outside the team, and a quiet item gets nothing.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
import signals  # noqa: E402
from test_share_notices import setup  # noqa: E402


def who(n, tag="r"):
    return {f"{tag}{i}" for i in range(n)}


def test_trending_needs_people_and_a_clear_lead():
    assert signals.trending({}) == []
    assert signals.trending({"a": who(4)}) == []                                  # too few people
    assert signals.trending({"a": who(5)}) == ["a"]
    assert signals.trending({"a": who(6), "b": who(6), "c": who(5)}) == []        # all alike: nothing stands out
    assert signals.trending({"a": who(9), "b": who(3), "c": who(2)}) == ["a"]
    many = {**{f"hot{i}": who(20 - i) for i in range(5)}, **{f"q{i}": who(2) for i in range(9)}}
    assert signals.trending(many) == ["hot0", "hot1", "hot2"]                     # only the top few
    assert signals.labels({"a": who(9)}, {"a": who(3), "b": who(3), "c": who(2)}, "saved", 3) == {"a": "trending", "b": "saved"}


def v(i):
    return f"{i:024x}"


def test_labels_from_real_readers_only():
    server, run = setup("signals")
    from fastapi.testclient import TestClient
    d = server.db
    run(d.reels.insert_one({"id": "R1", "lid": "L1", "slug": "c", "title": "In 60 seconds", "flipbook_id": "F12", "page": 1}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}

    def pulse(i, headers=None, **item):
        r = c.post("/api/public/libraries/c/pulse", headers=headers or {}, json={"visitor": v(i), "items": [item]})
        assert r.status_code == 200

    def public():
        server.signals_cache.clear()
        return c.get("/api/public/libraries/c/signals").json()

    p3 = {"flipbook_id": "F12", "page": 3}
    for i in range(1, 5):
        pulse(i, **p3)
    for _ in range(5):
        pulse(1, **p3)  # the same reader coming back is still one reader
    pulse(90, headers=O, **p3)  # a colleague, signed in...
    pulse(90, **p3)             # ...and on the same browser after signing out
    assert public()["pages"] == {}
    # a colleague reading as a registered reader, by email domain or by team membership
    run(d.subscribers.insert_many([{"id": "s8", "library_id": "L1", "email": "x@sdu.works"}, {"id": "s9", "library_id": "L1", "email": "G@example.com"}]))
    for n, sid in ((91, "s8"), (92, "s9")):
        pulse(n, headers={"X-Reader": server.make_reader_token(sid, "L1")}, **p3)
        pulse(n, **p3)
    assert public()["pages"] == {}
    pulse(5, **p3)
    out = public()
    assert out["pages"] == {"F12:3": "trending"}
    assert not any(ch.isdigit() for w in out["pages"].values() for ch in w)
    assert out["issues"] == {}  # the newest issue is always ahead, so it isn't called trending
    # a week later it has gone quiet
    run(d.pulse.update_many({}, {"$set": {"last": "2026-01-01T00:00:00+00:00"}}))
    assert public()["pages"] == {}
    # the cover, pages and videos that don't exist, and other libraries' issues record nothing
    before = run(d.pulse.count_documents({}))
    for bad in ({"flipbook_id": "F12", "page": 0}, {"flipbook_id": "F12", "page": 99}, {"flipbook_id": "NOPE", "page": 1}, {"reel": "NOPE"}):
        pulse(7, **bad)
    assert run(d.pulse.count_documents({})) == before


def test_saved_and_useful_and_the_managers_numbers():
    server, run = setup("signals2")
    from fastapi.testclient import TestClient
    d = server.db
    run(d.reels.insert_one({"id": "R1", "lid": "L1", "slug": "c", "title": "In 60 seconds", "flipbook_id": "F12", "page": 1}))
    run(d.subscribers.insert_one({"id": "t1", "library_id": "L1", "email": "x@sdu.works"}))
    keep = lambda sid, title, page, kind="card": {"id": f"{sid}{title}{page}{kind}", "sid": sid, "library_id": "L1", "kind": kind, "flipbook_id": "F12", "page": page, "title": title}
    run(d.desk.insert_many([keep("a", "Rent", 3), keep("b", "Rent", 3, "page"), keep("t1", "Rent", 3), keep("a", "Rent", 3, "page"),
                            keep("a", "x", 2, "note"), keep("b", "x", 2, "note"), keep("e", "x", 2, "note"),
                            *[keep(s, "In 60 seconds", 1) for s in "abe"]]))
    run(d.reactions.insert_many([{"flipbook_id": "F12", "visitor": v(i)} for i in range(3)]))
    c = TestClient(server.app)
    get = lambda: (server.signals_cache.clear(), c.get("/api/public/libraries/c/signals").json())[1]
    # two readers and a colleague isn't three; private notes never count; a video's saves are its own
    assert get() == {"pages": {}, "reels": {"R1": "saved"}, "issues": {"F12": "useful"}}
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    n = c.get("/api/libraries/L1/signals", headers=O).json()
    assert n["saved_pages"] == {} and n["saved_reels"] == {"R1": 3} and n["useful"] == {"F12": 3}
    run(d.desk.insert_one(keep("e", "Rent", 3)))
    assert get()["pages"] == {"F12:3": "saved"}
    assert c.get("/api/libraries/L1/signals").status_code == 401
    # deleting a reader takes their reading with them
    c.post("/api/public/libraries/c/pulse", headers={"X-Reader": server.make_reader_token("s1", "L1")}, json={"visitor": v(1), "items": [{"reel": "R1"}]})
    assert run(d.pulse.count_documents({"sid": "s1"})) == 1
    run(server.erase_reader("L1", "s1"))
    assert run(d.pulse.count_documents({})) == 0
