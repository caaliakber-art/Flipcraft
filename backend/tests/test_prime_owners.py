# Only the colleagues chosen on the Team page can tell who is Prime: the workspace's first owner to begin
# with, then whoever they tick. Managers, Senior leadership and even a second owner see Prime readers as
# ordinary readers until then, in every answer the server gives.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def test_only_chosen_colleagues_see_prime(monkeypatch):
    server, run = setup("prime-owners")
    from fastapi.testclient import TestClient
    run(server.db.workspaces.update_one({"id": "1"}, {"$set": {"owner_user_id": "u1"}}))
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "manager"}}))
    run(server.db.users.insert_many([{"id": "u3", "name": "Partner", "email": "p@example.com"}, {"id": "u4", "name": "Second owner", "email": "o@example.com"}]))
    run(server.db.members.insert_many([{"workspace_id": "1", "user_id": "u3", "role": "member", "level": "partner"},
                                       {"workspace_id": "1", "user_id": "u4", "role": "owner"}]))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    c = TestClient(server.app)
    H = lambda u: {"Authorization": "Bearer " + server.make_token(u, "1")}
    first = H("u1")
    c.put("/api/libraries/L1/material/reader/s1", headers=first, json={"confirmed": True, "profile": {"earns": "Tea", "decides": "Tax"}, "owner_uid": "u2"})
    lib = run(server.db.libraries.find_one({"id": "L1"}, {"_id": 0}))
    run(server.check_prime(lib))
    for u in ("u2", "u3", "u4"):  # manager, Senior leadership, a second owner
        h = H(u)
        subs = c.get("/api/libraries/L1/subscribers", headers=h).json()
        assert all("personal" not in x and x["group"] != "prime" for x in subs)
        assert "personal" not in c.get("/api/libraries/L1/insights", headers=h).json()["kpis"]
        for path in ("/api/libraries/L1/personal", "/api/libraries/L1/subscribers/s1/personal", "/api/libraries/L1/notes"):
            assert c.get(path, headers=h).status_code == 403, (u, path)
        assert c.put("/api/libraries/L1/personal", headers=h, json={"cap": 50}).status_code == 403
        assert c.put("/api/libraries/L1/subscribers/s1/personal", headers=h, json={"on": False}).status_code == 403
        assert c.put("/api/libraries/L1/material/reader/s1", headers=h, json={"confirmed": True, "about": "x"}).status_code == 403
        assert c.post("/api/libraries/L1/prepared/draft-waiting", headers=h).status_code == 403
        assert not any(n["kind"].startswith("prime") for n in c.get("/api/team/alerts", headers=h).json()["news"])
        assert not c.get("/api/auth/me", headers=h).json()["user"]["sees_prime"]
        assert "sees_prime" not in c.get("/api/team", headers=h).json()["members"][0]
    brief = c.get("/api/libraries/L1/brief", headers=H("u4")).json()
    assert "personal_readers" not in brief
    # the backup of a second owner carries no Prime material or marks
    import io
    import json
    import zipfile
    z = zipfile.ZipFile(io.BytesIO(c.get("/api/backup", headers=H("u4")).content))
    assert "material.json" not in z.namelist() and "prepared.json" not in z.namelist()
    assert all("personal" not in x for x in json.loads(z.read("subscribers.json")))
    # the first owner sees it all and is reminded
    assert any(x.get("personal") for x in c.get("/api/libraries/L1/subscribers", headers=first).json())
    assert c.get("/api/libraries/L1/notes", headers=first).status_code == 200
    assert any(n["kind"] == "prime" for n in c.get("/api/team/alerts", headers=first).json()["news"])
    assert c.get("/api/auth/me", headers=first).json()["user"]["sees_prime"]
    # only someone who sees Prime hands it on, and nobody changes their own
    assert c.put("/api/team/u3", headers=H("u4"), json={"sees_prime": True}).status_code == 403
    assert c.put("/api/team/u1", headers=first, json={"sees_prime": False}).status_code == 400
    assert c.put("/api/team/u4", headers=first, json={"sees_prime": True}).status_code == 200
    assert any(x.get("personal") for x in c.get("/api/libraries/L1/subscribers", headers=H("u4")).json())
    assert c.get("/api/libraries/L1/notes", headers=H("u4")).status_code == 200
    team = c.get("/api/team", headers=first).json()
    assert team["can_grant_prime"] and {x["user_id"]: x["sees_prime"] for x in team["members"]} == {"u1": True, "u2": False, "u3": False, "u4": True}
    # and takes it back
    assert c.put("/api/team/u4", headers=first, json={"sees_prime": False}).status_code == 200
    assert c.get("/api/libraries/L1/notes", headers=H("u4")).status_code == 403
