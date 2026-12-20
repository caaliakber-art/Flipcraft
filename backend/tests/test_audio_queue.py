# Audio queue: the daily voice allowance pauses work, finished parts are kept, and the
# server carries on by itself the next day; a whole library can be lined up at once.
import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402

DAILY = '{"error": {"code": 429, "details": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}}'


def test_voice_stops_at_the_daily_allowance():
    import audio

    class R:
        status_code = 429
        text = DAILY

    class C:
        async def post(self, *a, **k):
            return R()
    os.environ["GEMINI_API_KEY"] = "k"
    try:
        asyncio.new_event_loop().run_until_complete(audio.voice("Hello", C(), ["v"]))
        assert False, "should stop"
    except audio.QuotaError:
        pass
    assert audio.daily_limit(429, DAILY) and not audio.daily_limit(429, '{"quotaId": "GenerateRequestsPerMinute"}')


def test_render_keeps_parts_and_picks_up_where_it_stopped():
    import audio
    spoken, store = [], {}
    allowance = [1]

    async def fake_speak(text, client, voices=None):
        if not allowance[0]:
            raise audio.QuotaError("used up")
        allowance[0] -= 1
        spoken.append(text)
        return b"\x00\x00" * audio.RATE

    async def no_voices(client):
        return ["v"]

    class Cache:
        async def get(self, i, text):
            return store.get((i, text))

        async def put(self, i, text, mp3, secs):
            store[(i, text)] = (mp3, secs)
    orig_speak, orig_voices, orig_sleep = audio.speak, audio.pick_voices, audio.asyncio.sleep
    async def quick(_):
        await orig_sleep(0)
    audio.speak, audio.pick_voices, audio.asyncio.sleep = fake_speak, no_voices, quick
    os.environ["GEMINI_API_KEY"] = "k"
    parts = [{"title": "A", "page": 0, "text": "a"}, {"title": "B", "page": 1, "text": "b"}]
    loop = asyncio.new_event_loop()
    try:
        try:
            loop.run_until_complete(audio.render(parts, None, Cache()))
            assert False
        except audio.QuotaError:
            pass
        assert spoken == ["a"] and len(store) == 1
        allowance[0] = 5  # the next day
        out = loop.run_until_complete(audio.render(parts, None, Cache()))
    finally:
        audio.speak, audio.pick_voices, audio.asyncio.sleep = orig_speak, orig_voices, orig_sleep
    assert spoken == ["a", "b"] and out["chapters"][1]["start"] > 1.5 and len(out["mp3"]) > 1000


def test_library_queue_drafts_voices_and_resumes():
    server, run = setup("audioqueue")
    from fastapi.testclient import TestClient
    import audio
    run(server.db.libraries.update_one({"id": "L1"}, {"$push": {"items": {"flipbook_id": "F11", "label": "November 2026", "date": "2026-11"}}}))
    run(server.db.flipbooks.insert_one({"id": "F11", "title": "Communique", "owner_hash": "ws:1", "page_count": 4, "is_deleted": False, "status": "ready", "created_at": server.now_iso()}))
    run(server.db.pagetext.insert_one({"flipbook_id": "F11", "page": 1, "text": "TDS on rent changes from April. " * 3}))

    async def fake_draft(pages, **kw):
        return [{"title": "Page 2", "page": 1, "text": pages[0]["text"][:40]}]
    calls = {"render": 0, "quota": True}

    async def fake_render(sections, on_progress=None, cache=None):
        calls["render"] += 1
        if calls["quota"]:
            calls["quota"] = False
            raise audio.QuotaError("used up")
        return {"mp3": b"ID3" + b"\x00" * 100, "duration": 12.0, "chapters": [{"title": "Page 2", "page": 1, "start": 0}]}

    async def fake_store(data, ctype, ext, folder, ohash, name="", private=False):
        return f"{folder}/x.{ext}"

    async def no_drop(old, new):
        return None
    saved = (audio.draft_reading, audio.render, server.store_file, server.drop_old_audio)
    audio.draft_reading, audio.render = fake_draft, fake_render
    server.store_file, server.drop_old_audio = fake_store, no_drop
    try:
        _queue_flow(server, run, calls)
    finally:
        audio.draft_reading, audio.render, server.store_file, server.drop_old_audio = saved


def _queue_flow(server, run, calls):
    from fastapi.testclient import TestClient
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    # November: checked by the team first; December: voiced as drafted
    r = c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": False, "flipbook_ids": ["F11"]}).json()
    assert r["added"] == 1
    run(server.db.audio.update_one({"flipbook_id": "F11"}, {"$set": {"status": "queued"}}))  # the kick may have run already
    run(server.audio_queue_step())
    nov = run(server.db.audio.find_one({"flipbook_id": "F11"}))
    assert nov["status"] == "draft" and nov["for_review"] and nov["script"][0]["page"] == 1
    r = c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True}).json()
    dec = run(server.db.audio.find_one({"flipbook_id": "F12"}))
    if dec["status"] == "queued":
        run(server.audio_queue_step())
        dec = run(server.db.audio.find_one({"flipbook_id": "F12"}))
    # the voice allowance ran out: paused until it comes back, nothing lost
    assert dec["status"] == "waiting" and dec["resume_at"] > server.now_iso() and dec["script"]
    assert not run(server.audio_queue_step())  # not due yet
    q = c.get("/api/libraries/L1/audio/queue", headers=O).json()
    assert q["paused_until"] == dec["resume_at"]
    run(server.db.audio.update_one({"flipbook_id": "F12"}, {"$set": {"resume_at": "2000-01-01"}}))
    assert run(server.audio_queue_step())
    dec = run(server.db.audio.find_one({"flipbook_id": "F12"}))
    assert dec["status"] == "ready" and dec["path"].endswith(".mp3") and calls["render"] == 2
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "Communique"}}))
    lib = c.get("/api/public/libraries/c").json()
    assert next(i for i in lib["items"] if i["flipbook_id"] == "F12")["audio"]["kind"] == "reading"


def test_queue_can_be_stopped():
    server, run = setup("audioqueuestop")
    from fastapi.testclient import TestClient
    import audio

    async def never(*a, **k):
        raise audio.QuotaError("used up")
    saved, audio.draft_reading = audio.draft_reading, never
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    try:
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        c.delete("/api/libraries/L1/audio/queue", headers=O)
    finally:
        audio.draft_reading = saved
    assert run(server.db.audio.find_one({"flipbook_id": "F12"})) is None
