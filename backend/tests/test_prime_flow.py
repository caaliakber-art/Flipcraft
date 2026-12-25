# Prime as a monthly routine the communique team runs on its own: a guided profile and a colleague
# for each client, a list of who is waiting, bell reminders when an issue is out, drafts in bulk,
# and a sign when the client opened their piece.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def prep_fake(server):
    async def prep(firm, issue, reader, material, pages, asked, read, month=""):
        assert "NEVER MENTION" in material and "the Pune dispute" in material
        return {"title": "December for Harbour Lane's exports", "intro": "We read the issue against your export lines.",
                "points": [{"head": "Export refunds use a new form", "body": "Claims for exported tea now go on a shorter form linked to shipping bills.", "page": 2}]}
    server.lens_mod.write_prepared = prep


def test_prime_routine(monkeypatch):
    server, run = setup("prime")
    from fastapi.testclient import TestClient
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "manager", "title": "Senior Manager", "sees_prime": True}}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))  # quick sign-up: no company, no industry
    prep_fake(server)
    c = TestClient(server.app)
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    lst = c.get("/api/libraries/L1/notes", headers=G).json()
    r = lst["readers"][0]
    assert r["state"] == "setup" and [q["key"] for q in lst["questions"]][:2] == ["earns", "operates"]
    assert {x["uid"] for x in lst["colleagues"]} == {"u1", "u2"} and lst["due"]
    # the team fills in what sign-up left out
    who = c.put("/api/libraries/L1/prime/s1/reader", headers=G, json={"organisation": "Harbour Lane Foods", "designation": "CFO",
                                                                         "industries": ["Retail and consumer goods", "Nonsense"]}).json()["reader"]
    assert who["organisation"] == "Harbour Lane Foods" and who["industries"] == ["Retail and consumer goods"]
    # a thin profile isn't enough to draft from
    c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"confirmed": True, "profile": {"earns": "Tea, coffee and salt, sold across India and abroad."}})
    assert c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]["state"] == "setup"
    m = c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"confirmed": True, "profile": {"earns": "Tea, coffee and salt.", "decides": "Group tax and treasury.",
                                                                                  "never": "the Pune dispute"}, "owner_uid": "u2"}).json()["material"]
    assert m["owner_uid"] == "u2" and m["profile"]["never"] == "the Pune dispute"
    assert c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"owner_uid": "nobody"}).status_code == 400
    assert any(x["uid"] == "u2" and x["approves"] for x in c.get("/api/libraries/L1/notes", headers=G).json()["colleagues"])
    r = c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]
    assert r["state"] == "draft" and r["owner_name"] == "Gita" and not r["overdue"]
    # the issue is out: the colleague hears it once on the bell
    lib = run(server.db.libraries.find_one({"id": "L1"}, {"_id": 0}))
    run(server.check_prime(lib))
    run(server.check_prime(lib))
    told = run(server.db.notices.find({"kind": "prime"}, {"_id": 0}).to_list(10))
    assert len(told) == 1 and told[0]["to"] == ["u2"] and "1 Prime piece to prepare" in told[0]["title"]
    # draft everyone waiting
    w = c.post("/api/libraries/L1/prepared/draft-waiting", headers=G).json()
    assert w["done"] == ["s1"] and w["left"] == 0
    assert c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]["state"] == "check"
    # a hand edit that sells is stopped at approval
    bad = {"title": "December", "intro": "Our services cover this.", "points": [{"head": "x", "body": "y"}], "publish": True, "nothing_confidential": True}
    assert "reads as selling" in c.put("/api/libraries/L1/prepared/s1", headers=G, json=bad).json()["detail"]
    ok = {"title": "December for Harbour Lane", "intro": "", "points": [{"head": "Import of services", "body": "GST on import of services changes."}], "publish": True, "nothing_confidential": True}
    assert c.put("/api/libraries/L1/prepared/s1", headers=G, json=ok).json()["prepared"]["status"] == "published"
    assert c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]["state"] == "shown"
    # the client opens it
    R = {"X-Reader": server.make_reader_token("s1", "L1", via="invite")}
    assert c.post("/api/public/libraries/c/prepared/seen", headers=R).json()["ok"]
    r = c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]
    assert r["state"] == "seen" and r["prepared"]["opens"] == 1
    assert not c.post("/api/public/libraries/c/prepared/seen").json()["ok"]
    # overdue: a week later, anything unapproved is flagged and the colleague is reminded
    run(server.db.prepared.update_one({"sid": "s1"}, {"$set": {"status": "draft"}}))
    run(server.db.prime_cycles.update_many({}, {"$set": {"started_at": "2026-01-01T00:00:00+00:00"}}))
    assert c.get("/api/libraries/L1/notes", headers=G).json()["readers"][0]["overdue"]
    run(server.check_prime(lib))
    assert run(server.db.notices.find_one({"kind": "prime-late"}, {"_id": 0}))["to"] == ["u2"]


def test_approved_piece_shows_without_industries():
    server, run = setup("prime2")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    run(server.db.workspaces.update_one({"id": "1"}, {"$set": {"plan": "premium"}}))
    run(server.db.prepared.insert_one({"library_id": "L1", "flipbook_id": "F12", "sid": "s1", "status": "published", "title": "December for you",
                                       "points": [{"head": "A", "body": "B", "page": None}]}))
    server.lens_mod.key = lambda: "k"
    c = TestClient(server.app)
    sp = c.get("/api/public/libraries/c/space", headers={"X-Reader": server.make_reader_token("s1", "L1", via="invite")}).json()
    assert sp["status"] == "pick" and sp["prepared"]["title"] == "December for you"


def test_team_access_rule(monkeypatch):
    server, run = setup("prime3")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    run(server.db.subscribers.insert_one({"id": "s2", "library_id": "L1", "name": "Other client", "email": "b@example.com", "personal": True, "created_at": "2026-12-01"}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}  # a team member below Manager
    c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"confirmed": True, "profile": {"earns": "Tea", "decides": "Tax"}, "owner_uid": "u2"})
    # off: a team member can't open Prime work, even for their own client
    monkeypatch.setattr(server, "PRIME_TEAM_ACCESS", False)
    assert c.get("/api/libraries/L1/notes", headers=G).status_code == 403
    # on: they see only the clients mapped to them, can prepare, but can't approve or reassign
    monkeypatch.setattr(server, "PRIME_TEAM_ACCESS", True)
    lst = c.get("/api/libraries/L1/notes", headers=G).json()
    assert [r["sid"] for r in lst["readers"]] == ["s1"]
    assert c.put("/api/libraries/L1/material/reader/s2", headers=G, json={"confirmed": True, "profile": {"earns": "x"}}).status_code == 403
    assert c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"confirmed": True, "profile": {"earns": "Tea and salt", "decides": "Tax"}}).status_code == 200
    assert c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"owner_uid": "u2"}).status_code == 403
    piece = {"title": "December", "intro": "", "points": [{"head": "A", "body": "B"}]}
    assert c.put("/api/libraries/L1/prepared/s1", headers=G, json={**piece, "publish": False}).status_code == 200
    assert c.put("/api/libraries/L1/prepared/s1", headers=G, json={**piece, "publish": True, "nothing_confidential": True}).status_code == 403
    assert c.put("/api/libraries/L1/prepared/s1", headers=O, json={**piece, "publish": True, "nothing_confidential": True}).status_code == 200


def test_confidentiality_guards(monkeypatch):
    server, run = setup("prime4")
    from fastapi.testclient import TestClient
    import test_material
    gone = []
    monkeypatch.setattr(server, "put_object", lambda path, data, ct: {"path": path, "size": len(data)})
    monkeypatch.setattr(server.store, "delete_object", lambda Bucket, Key: gone.append(Key), raising=False)
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    # nothing is saved or uploaded without the colleague's confirmation
    # typed lines save without a tick (the screen shows a reminder); a file still needs one
    assert c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"profile": {"earns": "Tea"}}).status_code == 200
    assert c.put("/api/libraries/L1/material/industry/Mining and metals", headers=O, json={"about": "How mines sell ore."}).status_code == 200
    doc = test_material.docx("A public note on the tea business and its export markets.")
    ct = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    assert c.post("/api/libraries/L1/material/reader/s1/files", headers=O, files={"file": ("n.docx", doc, ct)}).status_code == 400
    f = c.post("/api/libraries/L1/material/reader/s1/files", headers=O, data={"confirmed": "1"}, files={"file": ("n.docx", doc, ct)}).json()["material"]["files"][0]
    path = run(server.db.material.find_one({"key": "s1"}))["files"][0]["path"]
    # private: the file can't be fetched from the open files route
    assert c.get(f"/api/files/{path}").status_code == 404
    # the approver confirms too
    piece = {"title": "December", "intro": "", "points": [{"head": "A", "body": "B"}], "publish": True}
    assert "confidence" in c.put("/api/libraries/L1/prepared/s1", headers=O, json=piece).json()["detail"]
    # removing a client removes their files from storage
    run(server.erase_reader("L1", "s1"))
    assert gone == [path] and run(server.db.material.find_one({"key": "s1"})) is None
    assert run(server.db.files.find_one({"storage_path": path}))["is_deleted"]
    assert f["name"] == "n.docx"


def test_company_facts_once_role_facts_per_person():
    server, run = setup("prime5")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "organisation": "Tea Co Ltd", "designation": "CFO"}}))
    run(server.db.subscribers.insert_one({"id": "s2", "library_id": "L1", "name": "Head of Tax", "email": "t@example.com", "personal": True,
                                          "organisation": "Tea Co. Ltd.", "designation": "Head of Tax", "created_at": "2026-12-01"}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    lst = c.get("/api/libraries/L1/notes", headers=O).json()
    key = lst["readers"][0]["company_key"]
    assert key == "tea" and {r["company_key"] for r in lst["readers"]} == {key}
    assert c.put(f"/api/libraries/L1/material/company/{key}", headers=O, json={"confirmed": True, "profile": {"earns": "Tea and salt across India."}}).status_code == 200
    assert c.put("/api/libraries/L1/material/company/nobody", headers=O, json={"confirmed": True, "profile": {"earns": "x"}}).status_code == 404
    c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"confirmed": True, "profile": {"decides": "Cash and reporting"}})
    c.put("/api/libraries/L1/material/reader/s2", headers=O, json={"confirmed": True, "profile": {"decides": "GST and income tax filings"}})
    subs = {s["id"]: s for s in run(server.db.subscribers.find({}, {"_id": 0}).to_list(5))}
    a, b = run(server.material_for("L1", subs["s1"])), run(server.material_for("L1", subs["s2"]))
    assert "Tea and salt" in a and "Tea and salt" in b and "Cash and reporting" in a and "GST and income tax" in b and "Cash" not in b
    rows = {r["sid"]: r for r in c.get("/api/libraries/L1/notes", headers=O).json()["readers"]}
    assert rows["s1"]["state"] == "draft" and rows["s2"]["state"] == "draft" and rows["s1"]["company_shared_with"] == ["Head of Tax"]


def test_release_fixes_from_the_sample_run(monkeypatch):
    server, run = setup("prime6")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "organisation": "Harbour Lane Foods"}}))
    run(server.db.subscribers.insert_one({"id": "s2", "library_id": "L1", "name": "Head of Tax", "email": "t@example.com", "personal": True,
                                          "organisation": "Harbour Lane Foods Ltd", "created_at": "2026-12-01"}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}  # below Manager
    # Ltd, Limited, Pvt don't make a second company
    assert server.company_key("Harbour Lane Foods Private Limited") == server.company_key("Harbour Lane Foods") == "harbour lane foods"
    key = "harbour lane foods"
    c.put(f"/api/libraries/L1/material/company/{key}", headers=O, json={"confirmed": True, "profile": {"earns": "Tea and salt.", "operates": "India and abroad."}})
    # a form that sends only one answer leaves the others alone; an empty profile changes nothing
    c.put(f"/api/libraries/L1/material/company/{key}", headers=O, json={"confirmed": True, "profile": {"operates": "India, UK and US."}})
    c.put(f"/api/libraries/L1/material/company/{key}", headers=O, json={"confirmed": True, "profile": {}})
    prof = run(server.db.material.find_one({"scope": "company", "key": key}))["profile"]
    assert prof["earns"] == "Tea and salt." and prof["operates"] == "India, UK and US."
    # the never-mention list stays out of the personal cards, which show without approval
    c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"confirmed": True, "profile": {"decides": "Tax", "never": "the Pune dispute",
                                                                                  "discussed": "their transfer pricing query"}, "owner_uid": "u2"})
    sub = run(server.db.subscribers.find_one({"id": "s1"}, {"_id": 0}))
    full, cards = run(server.material_for("L1", sub)), run(server.material_for("L1", sub, private=False))
    assert "Pune" in full and "transfer pricing" in full and "Pune" not in cards and "transfer pricing" not in cards and "Tax" in cards
    # sources name the profile when nothing else was given
    async def prep(*a, **kw):
        return {"title": "December", "intro": "", "points": [{"head": "A", "body": "B", "page": 1}]}
    monkeypatch.setattr(server.lens_mod, "write_prepared", prep)
    src = c.post("/api/libraries/L1/prepared/s1/draft", headers=O).json()["prepared"]["sources"]
    assert "Client profile" in src and any(x.startswith("Company profile") for x in src)
    # with team access off, Prime reminders go only to those who see Prime, even when a client is mapped to someone else
    lib = run(server.db.libraries.find_one({"id": "L1"}, {"_id": 0}))
    run(server.db.prepared.delete_many({}))
    run(server.check_prime(lib))
    assert any(n["kind"] == "prime" for n in c.get("/api/team/alerts", headers=O).json()["news"])
    assert not any(n["kind"].startswith("prime") for n in c.get("/api/team/alerts", headers=G).json()["news"])
    # with team access, the colleague can save the company answers of their own client
    monkeypatch.setattr(server, "PRIME_TEAM_ACCESS", True)
    assert c.put(f"/api/libraries/L1/material/company/{key}", headers=G, json={"confirmed": True, "profile": {"earns": "Tea, coffee and salt."}}).status_code == 200
    assert c.put("/api/libraries/L1/material/company/someone-else", headers=G, json={"confirmed": True, "profile": {"earns": "x"}}).status_code == 403


def test_draft_all_moves_past_failures(monkeypatch):
    server, run = setup("prime7")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    for i in range(2, 6):
        run(server.db.subscribers.insert_one({"id": f"s{i}", "library_id": "L1", "name": f"C{i}", "email": f"c{i}@example.com", "personal": True, "created_at": "2026-12-01"}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    for i in range(1, 6):
        c.put(f"/api/libraries/L1/material/reader/s{i}", headers=O, json={"confirmed": True, "profile": {"earns": f"Business {i}", "decides": "Tax"}})
    async def prep(firm, issue, reader, material, pages, asked, read, month=""):
        return None if "Business 5" not in material else {"title": "T", "intro": "", "points": [{"head": "A", "body": "B"}]}
    monkeypatch.setattr(server.lens_mod, "write_prepared", prep)
    skip, done = [], []
    for _ in range(5):
        w = c.post("/api/libraries/L1/prepared/draft-waiting", headers=O, json={"skip": skip}).json()
        skip += [f["sid"] for f in w["failed"]]
        done += w["done"]
        if not w["left"]:
            break
    assert done == ["s5"] and len(skip) == 4


def test_approved_piece_shows_when_cards_are_off():
    server, run = setup("prime8")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "industries": ["Retail and consumer goods"]}}))
    run(server.db.prepared.insert_one({"library_id": "L1", "flipbook_id": "F12", "sid": "s1", "status": "published", "title": "December for you",
                                       "intro": "", "points": [{"head": "A", "body": "B"}], "by_name": "Gita"}))
    c = TestClient(server.app)
    R = {"X-Reader": server.make_reader_token("s1", "L1", via="invite")}
    sp = c.get("/api/public/libraries/c/space", headers=R).json()
    assert sp["status"] == "off" and sp["prepared"]["title"] == "December for you"


def test_this_month_from_the_team(monkeypatch):
    server, run = setup("prime9")
    from fastapi.testclient import TestClient
    import test_material
    monkeypatch.setattr(server, "put_object", lambda path, data, ct: {"path": path, "size": len(data)})
    gone = []
    monkeypatch.setattr(server.store, "delete_object", lambda Bucket, Key: gone.append(Key), raising=False)
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True}}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"profile": {"earns": "Tea", "decides": "Tax", "discussed": "a private query"}})
    seen = {}
    async def prep(firm, issue, reader, material, pages, asked, read, month=""):
        seen["month"] = month
        return {"title": "December", "intro": "", "points": [{"head": "A", "body": "B", "page": 1}]}
    monkeypatch.setattr(server.lens_mod, "write_prepared", prep)
    # optional: a draft goes ahead without it, and says so
    w = c.post("/api/libraries/L1/prepared/draft-waiting", headers=O).json()
    assert w["done"] == ["s1"] and w["no_input"] == ["s1"] and seen["month"] == ""
    r = c.get("/api/libraries/L1/notes", headers=O).json()["readers"][0]
    assert r["month"] is None
    # the colleague's words lead the next draft and are named as a source; no tick for typed lines
    m = c.put("/api/libraries/L1/prime/s1/month", headers=O, json={"text": "Lead with the GST change on exports; they asked about it."}).json()["month"]
    assert m["text"].startswith("Lead with") and m["by_name"]
    doc = test_material.docx("A short note on what the team wants them to read first this month.")
    ct = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    assert c.post("/api/libraries/L1/prime/s1/month/files", headers=O, files={"file": ("m.docx", doc, ct)}).status_code == 400
    f = c.post("/api/libraries/L1/prime/s1/month/files", headers=O, data={"confirmed": "1"}, files={"file": ("m.docx", doc, ct)}).json()["month"]["files"][0]
    src = c.post("/api/libraries/L1/prepared/s1/draft", headers=O).json()["prepared"]["sources"]
    assert src[0] == "This month from the team" and "GST change" in seen["month"] and "read first" in seen["month"]
    assert c.get("/api/libraries/L1/notes", headers=O).json()["readers"][0]["month"]["files"][0]["name"] == "m.docx"
    # never in the personal cards
    sub = run(server.db.subscribers.find_one({"id": "s1"}, {"_id": 0}))
    assert "GST change" not in run(server.material_for("L1", sub, private=False))
    # stored with the issue: a new issue starts empty and shows last month's words
    run(server.db.prime_input.update_many({}, {"$set": {"flipbook_id": "OLD"}}))
    r = c.get("/api/libraries/L1/notes", headers=O).json()["readers"][0]
    assert r["month"] is None and r["last_month"]["text"].startswith("Lead with")
    # removing the client removes the file too
    run(server.erase_reader("L1", "s1"))
    assert len(gone) == 1 and run(server.db.prime_input.count_documents({})) == 0
    assert f["name"] == "m.docx"


def test_one_save_routes_company_answers():
    server, run = setup("prime10")
    from fastapi.testclient import TestClient
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "organisation": "Example Foods Ltd"}}))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    # the whole step is saved to the client; answers about the company land with the company
    c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"profile": {"earns": "Packaged foods.", "decides": "Tax filings"}})
    co = run(server.db.material.find_one({"scope": "company", "key": "example foods"}))
    me = run(server.db.material.find_one({"scope": "reader", "key": "s1"}))
    assert co["profile"]["earns"] == "Packaged foods." and "earns" not in me["profile"] and me["profile"]["decides"] == "Tax filings"
    assert c.get("/api/libraries/L1/notes", headers=O).json()["readers"][0]["state"] == "draft"
