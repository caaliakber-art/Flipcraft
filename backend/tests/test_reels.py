# Video Spots: the team adds a short video (uploaded through /media), readers see the ones
# that aren't hidden, and a video file is handed to the bucket directly when there is one.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def test_reels_added_listed_hidden_and_removed():
    server, run = setup("reels")
    from fastapi.testclient import TestClient
    run(server.db.files.insert_many([
        {"storage_path": "fc/media/video/v1.mp4", "owner_hash": "ws:1", "content_type": "video/mp4", "is_deleted": False},
        {"storage_path": "fc/media/image/p1.jpg", "owner_hash": "ws:1", "content_type": "image/jpeg", "is_deleted": False},
        {"storage_path": "fc/media/video/other.mp4", "owner_hash": "ws:9", "content_type": "video/mp4", "is_deleted": False}]))
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    body = {"video": "fc/media/video/v1.mp4", "poster": "fc/media/image/p1.jpg", "title": "E-way bills in 60 seconds", "caption": "From the podcast",
            "duration": 58, "width": 1080, "height": 1920, "flipbook_id": "F12", "page": 2}
    r = c.post("/api/libraries/L1/reels", headers=O, json=body).json()
    assert r["title"] == "E-way bills in 60 seconds" and not r["hidden"]
    # someone else's file, a poster that isn't an image, or an issue from elsewhere are refused
    assert c.post("/api/libraries/L1/reels", headers=O, json={**body, "video": "fc/media/video/other.mp4"}).status_code == 400
    assert c.post("/api/libraries/L1/reels", headers=O, json={**body, "poster": "fc/media/video/v1.mp4"}).status_code == 400
    assert c.post("/api/libraries/L1/reels", headers=O, json={**body, "flipbook_id": "NOPE"}).status_code == 400
    assert c.post("/api/libraries/L1/reels", json=body).status_code == 401
    pub = c.get("/api/public/libraries/c/reels").json()
    assert [x["id"] for x in pub] == [r["id"]] and pub[0]["page"] == 2
    assert c.put(f"/api/libraries/L1/reels/{r['id']}", headers=O, json={"hidden": True}).json()["hidden"]
    assert c.get("/api/public/libraries/c/reels").json() == []
    assert c.get("/api/libraries/L1/reels", headers=O).json()[0]["hidden"]
    c.delete(f"/api/libraries/L1/reels/{r['id']}", headers=O)
    assert c.get("/api/libraries/L1/reels", headers=O).json() == []
    # a colleague without access to reader data can't manage them
    run(server.db.members.update_one({"user_id": "u2"}, {"$set": {"level": "staff"}}))
    G = {"Authorization": "Bearer " + server.make_token("u2", "1")}
    assert c.get("/api/libraries/L1/reels", headers=G).status_code == 403


def test_video_files_go_to_the_bucket_directly(monkeypatch):
    server, run = setup("reelfile")
    from fastapi.testclient import TestClient
    run(server.db.files.insert_one({"storage_path": "fc/media/video/v1.mp4", "owner_hash": "ws:1", "content_type": "video/mp4", "is_deleted": False}))
    monkeypatch.setattr(server, "S3_ENDPOINT", "https://s3.us-west-004.backblazeb2.com")
    monkeypatch.setattr(server.store, "generate_presigned_url", lambda op, Params, ExpiresIn: f"https://bucket.example/{Params['Key']}?sig=1")
    c = TestClient(server.app)
    r = c.get("/api/files/fc/media/video/v1.mp4", follow_redirects=False)
    assert r.status_code == 307 and r.headers["location"] == "https://bucket.example/fc/media/video/v1.mp4?sig=1"


def test_shared_video_link_previews_the_reel(tmp_path, monkeypatch):
    server, run = setup("reelshare")
    from fastapi.testclient import TestClient
    from PIL import Image
    pic = tmp_path / "p.jpg"
    Image.new("RGB", (540, 960), (27, 55, 86)).save(pic)
    run(server.db.files.insert_one({"storage_path": "fc/media/image/p1.jpg", "owner_hash": "ws:1", "content_type": "image/jpeg", "is_deleted": False}))
    run(server.db.reels.insert_one({"id": "R1", "lid": "L1", "slug": "c", "video": "fc/media/video/v1.mp4", "poster": "fc/media/image/p1.jpg",
                                    "title": "E-way bills in 60 seconds", "caption": "From the podcast", "hidden": False, "created_at": server.now_iso()}))
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    import shutil
    monkeypatch.setattr(server, "download_to", lambda path, dest: shutil.copy(pic, dest))
    c = TestClient(server.app)
    html = c.get("/api/share/c?reel=R1").text
    assert "E-way bills in 60 seconds" in html and "/api/og/reel/R1.jpg" in html and "view=spots&amp;reel=R1" in html and "location.replace" in html
    # WhatsApp reads this page itself: no redirect away from it, and og:url names this page
    bot = c.get("/api/share/c?reel=R1", headers={"User-Agent": "WhatsApp/2.24.1 A"}).text
    assert "/api/og/reel/R1.jpg" in bot and "refresh" not in bot and "location.replace" not in bot
    assert 'og:url" content="http://testserver/api/share/c?reel=R1"' in bot
    img = c.get("/api/og/reel/R1.jpg")
    assert img.status_code == 200 and Image.open(__import__("io").BytesIO(img.content)).size == (800, 800)
    run(server.db.reels.update_one({"id": "R1"}, {"$set": {"hidden": True}}))
    assert "og/reel" not in c.get("/api/share/c?reel=R1").text  # a hidden video falls back to the library card


def test_short_links_open_the_same_thing():
    server, run = setup("short")
    from fastapi.testclient import TestClient
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    run(server.db.reels.insert_one({"id": "R1", "lid": "L1", "slug": "c", "video": "v.mp4", "poster": "", "title": "E-way bills in 60 seconds",
                                    "caption": "From the podcast", "hidden": False, "created_at": server.now_iso()}))
    c = TestClient(server.app)
    a = c.post("/api/public/libraries/c/short", json={"reel": "R1"}).json()
    assert len(a["code"]) == 6 and a["url"].endswith(f"/s/{a['code']}")
    assert c.post("/api/public/libraries/c/short", json={"reel": "R1"}).json()["code"] == a["code"]  # one code per thing
    b = c.post("/api/public/libraries/c/short", json={"issue": "F12", "h": 0}).json()
    assert b["code"] != a["code"]
    assert c.post("/api/public/libraries/c/short", json={"reel": "NOPE"}).status_code == 404
    assert c.post("/api/public/libraries/c/short", json={"issue": "NOPE"}).status_code == 404
    bot = c.get(f"/s/{a['code']}/w", headers={"User-Agent": "WhatsApp/2.24"}).text
    assert "E-way bills in 60 seconds" in bot and "refresh" not in bot and "location.replace" not in bot and f'og:url" content="http://testserver/s/{a["code"]}/w"' in bot
    person = c.get(f"/s/{a['code']}/w").text
    assert "location.replace" in person and "reel=R1" in person and "via=whatsapp" in person
    assert "issue=F12" in c.get(f"/s/{b['code']}").text
    assert c.get("/s/zzzzzz", follow_redirects=False).status_code == 302


def test_short_links_on_a_links_only_site(monkeypatch):
    server, run = setup("short2")
    from fastapi.testclient import TestClient
    monkeypatch.setattr(server, "SHORT_BASE", "https://sdu-spots.onrender.com")
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "December 2026"}}))
    c = TestClient(server.app)
    a = c.post("/api/public/libraries/c/short", json={}).json()
    assert a["url"] == f"https://sdu-spots.onrender.com/{a['code']}"
    # a preview reader that doesn't name itself still stays on the page: the refresh is only for no-script browsers
    html = c.get(f"/s/{a['code']}").text
    assert "<noscript><meta http-equiv=\"refresh\"" in html and "og:image" in html
