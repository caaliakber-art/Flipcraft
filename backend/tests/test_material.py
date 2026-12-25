# Personal edition: the communique team's own material about a reader's business (lines and
# uploaded files, for one reader or a whole industry) leads the "Prepared for you" piece, which
# reaches the reader only once a colleague approves it.
import io
import os
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def docx(text):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
                   + "".join(f"<w:p><w:r><w:t>{t}</w:t></w:r></w:p>" for t in text.split("\n")) + "</w:body></w:document>")
    return b.getvalue()


def test_material_leads_the_prepared_piece(monkeypatch):
    server, run = setup("material")
    from fastapi.testclient import TestClient
    saved = []
    monkeypatch.setattr(server, "put_object", lambda path, data, ct: saved.append(path) or {"path": path, "size": len(data)})
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "manager", "title": "Senior Manager", "sees_prime": True}}))
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": True, "industries": ["Mining and metals"], "organisation": "Northfield Minerals"}}))
    run(server.db.lens_personal.insert_one({"library_id": "L1", "flipbook_id": "F12", "sid": "s1", "toc_hash": "abc", "cards": []}))
    c = TestClient(server.app)
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    # nothing to build from yet
    assert c.post("/api/libraries/L1/prepared/s1/draft", headers=G).status_code == 400
    m = c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"confirmed": True, "about": "Two open-cast mines in Odisha; ore moves by road to the port."}).json()["material"]
    assert m["about"].startswith("Two open-cast") and m["by_name"] == "Gita"
    # new material means their personal cards are written again
    assert run(server.db.lens_personal.find_one({"sid": "s1"}))["toc_hash"] == ""
    f = c.post("/api/libraries/L1/material/industry/Mining and metals/files", headers=G,
               data={"confirmed": "1"}, files={"file": ("Mining primer.docx", docx("Royalty is paid per tonne despatched.\nMost mines contract out haulage."),
                               "application/vnd.openxmlformats-officedocument.wordprocessingml.document")}).json()["material"]
    assert f["files"][0]["name"] == "Mining primer.docx" and f["files"][0]["chars"] > 40 and saved
    assert c.post("/api/libraries/L1/material/industry/Mining and metals/files", headers=G, data={"confirmed": "1"}, files={"file": ("x.exe", b"MZ....", "application/octet-stream")}).status_code == 400
    assert c.put("/api/libraries/L1/material/industry/Nonsense", headers=G, json={"confirmed": True, "about": "x"}).status_code == 404
    seen = {}

    async def prep(firm, issue, reader, material, pages, asked, read, month=""):
        seen["m"] = material
        return {"title": "December for Northfield's mines and haulage", "intro": "We read this issue against your two mines.",
                "points": [{"head": "E-way bills on ore trucks", "body": "Every e-way bill carries a 14-digit number from 1 January. Ask your haulage contractor to check their software.", "page": 2}]}
    server.lens_mod.write_prepared = prep
    d = c.post("/api/libraries/L1/prepared/s1/draft", headers=G).json()
    assert seen["m"].index("Two open-cast") < seen["m"].index("Royalty is paid")  # the reader's own lines first, then the industry's
    assert d["prepared"]["status"] == "draft" and "Mining primer.docx" in d["prepared"]["sources"]
    assert run(server.db.prepared.find_one({"sid": "s1", "status": "published"})) is None  # a draft never reaches the reader
    lst = c.get("/api/libraries/L1/notes", headers=G).json()
    assert lst["readers"][0]["material"]["about"] and lst["readers"][0]["prepared"]["status"] == "draft"
    assert any(i["key"] == "Mining and metals" and i["material"]["files"] for i in lst["industries"])
    assert c.put("/api/libraries/L1/prepared/s1", headers=G, json={"title": "", "points": [], "publish": True, "nothing_confidential": True}).status_code == 400
    s = c.put("/api/libraries/L1/prepared/s1", headers=G, json={**d["draft"], "publish": True, "nothing_confidential": True}).json()["prepared"]
    assert s["status"] == "published" and s["by_name"] == "Gita" and s["by_title"] == "Senior Manager"
    # remove a file
    fid = f["files"][0]["id"]
    assert c.delete(f"/api/libraries/L1/material/industry/Mining and metals/files/{fid}", headers=G).json()["material"]["files"] == []
    # a colleague not chosen to see Prime can't, readers off Prime can't
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "staff", "sees_prime": False}}))
    assert c.put("/api/libraries/L1/material/reader/s1", headers=G, json={"confirmed": True, "about": "x"}).status_code == 403
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    run(server.db.subscribers.update_one({"id": "s1"}, {"$set": {"personal": False}}))
    assert c.put("/api/libraries/L1/material/reader/s1", headers=O, json={"confirmed": True, "about": "x"}).status_code == 404


def test_prepared_checks():
    import lens
    ok = lens._prep_ok({"title": "December for your mines", "intro": "We read it for you.", "points": [{"head": "E-way bills", "body": "A new number from January."}]})
    assert ok["points"][0]["page"] is None
    assert lens._prep_ok({"title": "December", "intro": "Our services can help.", "points": [{"head": "x", "body": "y"}]}) == {}
    assert lens._prep_ok({"title": "December", "intro": "", "points": []}) == {}


def test_tax_wording_is_not_selling():
    import lens
    for ok in ("GST on import of services changes from January.", "Exporters of services file a new refund form.",
               "The net offer price must be disclosed.", "The FAST-DS fee is Rs 1 lakh."):
        assert lens.plain(ok), ok
    for bad in ("Our services cover this.", "We offer a review of your claims.", "Our fees are modest.", "Let us help you file it."):
        assert not lens.plain(bad), bad
