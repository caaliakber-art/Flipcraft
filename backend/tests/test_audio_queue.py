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


def test_a_used_up_model_means_wait_not_fail():
    """The daily limit on one voice model and any other trouble on the rest still waits for tomorrow."""
    import audio
    orig, waits = audio.asyncio.sleep, []

    async def quick(s):
        waits.append(s)
    os.environ["GEMINI_API_KEY"] = "k"

    def speak_with(answer):
        class C:
            async def post(self, url, json=None, headers=None):
                class R:
                    status_code, text = answer(url)
                return R()
        try:
            asyncio.new_event_loop().run_until_complete(audio.voice("Hello", C(), ["lib", "Charon"]))
        except audio.AudioError as e:
            return type(e)
    audio.asyncio.sleep = quick
    try:
        assert speak_with(lambda u: (400, "no such voice") if "2.5" in u else (429, DAILY)) is audio.QuotaError
        assert waits == []  # nothing left worth waiting for today
        assert speak_with(lambda u: (503, "busy") if "lite" in u else (429, DAILY)) is audio.QuotaError
        assert speak_with(lambda u: (503, "busy")) is audio.AudioError
    finally:
        audio.asyncio.sleep = orig


def _library(name, *issues):
    server, run = setup(name)
    for fid, date in issues:
        run(server.db.libraries.update_one({"id": "L1"}, {"$push": {"items": {"flipbook_id": fid, "label": date, "date": date}}}))
        run(server.db.flipbooks.insert_one({"id": fid, "title": "Communique", "owner_hash": "ws:1", "page_count": 4, "is_deleted": False, "status": "ready", "created_at": server.now_iso()}))
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "Communique"}}))
    return server, run, {"Authorization": "Bearer " + server.make_token("u1", "1")}


def _with(server, draft, render, go):
    import audio

    async def store(data, ctype, ext, folder, ohash, name="", private=False):
        return f"{folder}/x.{ext}"

    async def no_drop(old, new):
        return None

    async def no_kick():
        return None
    saved = (audio.draft_reading, audio.render, server.store_file, server.drop_old_audio, server.audio_queue_kick)
    audio.draft_reading, audio.render, server.store_file, server.drop_old_audio, server.audio_queue_kick = draft, render, store, no_drop, no_kick
    try:
        go()
    finally:
        audio.draft_reading, audio.render, server.store_file, server.drop_old_audio, server.audio_queue_kick = saved


WORDS = [{"title": "Page 1", "page": 0, "text": "One."}, {"title": "Page 2", "page": 1, "text": "Two."}]
MADE = {"mp3": b"ID3", "duration": 9.0, "chapters": [{"title": "Page 1", "page": 0, "start": 0}, {"title": "Page 2", "page": 1, "start": 4}]}


def test_newest_first_retries_and_reason():
    from fastapi.testclient import TestClient
    import audio
    server, run, O = _library("audioretry", ("F11", "2026-11"), ("F01", "2026-01"))
    c, order, fault = TestClient(server.app), [], [True]
    get = lambda fid: run(server.db.audio.find_one({"flipbook_id": fid}))

    async def draft(pages, issue="", **kw):
        order.append(issue)
        return WORDS

    async def render(sections, on_progress=None, cache=None):
        if fault[0]:
            await on_progress(1, 2)  # the same first page each time, so this never counts as moving on
            raise audio.AudioError("The voice service is busy")
        return MADE

    def go():
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        for _ in range(3):
            assert run(server.audio_queue_step())
        assert order[0].startswith("December") and order[1].startswith("2026-11")
        assert get("F12")["status"] == "waiting" and get("F12")["resume_at"] > server.now_iso()
        for _ in range(4):
            run(server.db.audio.update_one({"flipbook_id": "F12"}, {"$set": {"resume_at": "2000-01-01"}}))
            run(server.audio_queue_step())
        row = next(i for i in c.get("/api/libraries/L1/audio/queue", headers=O).json()["items"] if i["flipbook_id"] == "F12")
        assert row["status"] == "failed" and "busy" in row["error"]
        # asked again: it goes on with the words it has, not a new draft
        fault[0] = False
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        assert get("F12")["status"] == "waiting"
        assert run(server.audio_queue_step())
        assert get("F12")["status"] == "ready" and get("F12")["live_kind"] == "reading" and len(order) == 3
    _with(server, draft, render, go)


def test_old_briefing_is_not_taken_for_a_reading():
    from fastapi.testclient import TestClient
    server, run, O = _library("audiooctober")
    c = TestClient(server.app)
    briefing = [{"title": "Welcome", "page": 9, "text": "Hi."}, {"title": "Due dates", "page": 1, "text": "Dates."}]
    run(server.db.audio.insert_one({"library_id": "L1", "flipbook_id": "F12", "status": "failed", "kind": "reading", "path": "a/old.mp3", "duration": 258.5,
                                    "approved_at": "2026-12-01", "script": briefing, "chapters": [{**b, "start": 0} for b in briefing]}))

    async def draft(pages, **kw):
        return WORDS

    async def render(sections, on_progress=None, cache=None):
        assert sections == WORDS  # never the old briefing's words
        return MADE

    def live():
        server.library_cache.clear()
        return c.get("/api/public/libraries/c").json()["items"][0]["audio"]

    def go():
        assert live()["kind"] == "briefing"
        assert c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True}).json()["added"] == 1
        assert live()["kind"] == "briefing"
        assert run(server.audio_queue_step())
        assert live()["kind"] == "reading"
        assert c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True}).json()["added"] == 0
    _with(server, draft, render, go)


def test_pause_holds_after_the_current_page_and_resumes():
    from fastapi.testclient import TestClient
    server, run, O = _library("audiopause", ("F11", "2026-11"))
    c, drafts = TestClient(server.app), []
    pause = lambda on: c.put("/api/libraries/L1/audio/queue/pause", headers=O, json={"paused": on})
    get = lambda fid: run(server.db.audio.find_one({"flipbook_id": fid}))

    async def draft(pages, issue="", **kw):
        drafts.append(issue)
        return WORDS

    async def render(sections, on_progress=None, cache=None):
        if len(drafts) == 1 and not get_paused[0]:
            get_paused[0] = True
            await server.db.libraries.update_one({"id": "L1"}, {"$set": {"audio_paused": True}})
        await on_progress(1, 2)
        await on_progress(2, 2)
        return MADE
    get_paused = [False]

    def go():
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        assert run(server.audio_queue_step())
        assert get("F12")["status"] == "waiting" and get("F12")["progress"] == [1, 2]
        assert not run(server.audio_queue_step())
        assert c.get("/api/libraries/L1/audio/queue", headers=O).json()["paused"] is True
        assert c.put("/api/libraries/L1/audio/queue/pause", json={"paused": False}).status_code in (401, 403)
        assert pause(False).json()["paused"] is False
        assert run(server.audio_queue_step())
        assert get("F12")["status"] == "ready" and drafts == drafts[:1]
        # stopping keeps the words, and starting again uses them
        run(server.db.audio.update_one({"flipbook_id": "F11"}, {"$set": {"status": "waiting", "script": WORDS, "script_kind": "reading"}}))
        c.delete("/api/libraries/L1/audio/queue", headers=O)
        assert get("F11")["status"] == "draft"
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        assert get("F11")["status"] == "waiting"
    _with(server, draft, render, go)


def test_a_reading_is_made_and_saved_end_to_end():
    """Only Google and the file store are stand-ins. The page is encoded and saved for real:
    tests that stubbed that part once hid that no voiced page could be saved at all."""
    import base64
    import json
    import audio
    from fastapi.testclient import TestClient
    server, run, O = _library("audiosaved")
    os.environ["GEMINI_API_KEY"] = "k"
    voiced, files = [], []

    class Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, *a, **k):
            return R({"voices": []})

        async def post(self, url, json=None, headers=None):
            if "speechConfig" in json["generationConfig"]:
                voiced.append(json["contents"][0]["parts"][0]["text"])
                if len(voiced) == 2:
                    return R(None, 429, DAILY)
                return R(said({"inlineData": {"data": base64.b64encode(b"\x01\x00" * audio.RATE).decode()}}))
            if "systemInstruction" in json:
                return R(said({"text": dumps({"sections": [{"title": "One", "page": 2, "text": "First."}, {"title": "One again", "page": 2, "text": "Second."}]})}))
            return R(said({"text": "First."}))
    dumps = json.dumps

    class R:
        def __init__(self, body, status_code=200, text=""):
            self.body, self.status_code, self.text = body, status_code, text

        def json(self):
            return self.body

    def said(part):
        return {"candidates": [{"content": {"parts": [part]}}]}

    async def store(data, ctype, ext, folder, ohash, name="", private=False):
        files.append(bytes(data))
        return f"{folder}/x.{ext}"

    async def no_kick():
        return None
    saved = (audio.httpx.AsyncClient, audio.TTS_MODELS, audio.asyncio.sleep, server.store_file, server.audio_queue_kick)
    real_sleep = saved[2]
    audio.httpx.AsyncClient, audio.TTS_MODELS = lambda **k: Client(), ["tts"]
    server.store_file, server.audio_queue_kick = store, no_kick
    audio.asyncio.sleep = lambda s, *a: real_sleep(0)
    db_audio = server.db.audio
    try:
        c = TestClient(server.app)
        c.post("/api/libraries/L1/audio/queue", headers=O, json={"auto": True})
        assert run(server.audio_queue_step())
        a = run(db_audio.find_one({"flipbook_id": "F12"}))
        assert a["status"] == "waiting" and a["progress"] == [1, 2], a.get("error")
        assert type(run(server.db.audio_parts.find_one({"flipbook_id": "F12"}))["mp3"]) is bytes
        run(db_audio.update_one({"flipbook_id": "F12"}, {"$set": {"resume_at": "2000-01-01"}}))
        assert run(server.audio_queue_step())
        a = run(db_audio.find_one({"flipbook_id": "F12"}))
        assert a["status"] == "ready" and len(a["chapters"]) == 2 and a["duration"] > 3.5 and len(files[0]) > 10000
        assert sum("First." in v for v in voiced) == 1  # the page made before the pause was not voiced again
    finally:
        audio.httpx.AsyncClient, audio.TTS_MODELS, audio.asyncio.sleep, server.store_file, server.audio_queue_kick = saved


def test_resume_tries_faults_again_but_not_the_allowance():
    from fastapi.testclient import TestClient
    server, run, O = _library("audioresume", ("F11", "2026-11"))
    for fid, tries in (("F12", 2), ("F11", 0)):
        run(server.db.audio.insert_one({"library_id": "L1", "flipbook_id": fid, "status": "waiting", "script": WORDS, "tries": tries, "resume_at": "2999-01-01"}))

    def go():
        assert TestClient(server.app).put("/api/libraries/L1/audio/queue/pause", headers=O, json={"paused": False}).status_code == 200
        assert "resume_at" not in run(server.db.audio.find_one({"flipbook_id": "F12"}))
        assert run(server.db.audio.find_one({"flipbook_id": "F11"}))["resume_at"] == "2999-01-01"
    _with(server, None, None, go)


def test_dashboard_never_shows_raw_errors():
    from fastapi.testclient import TestClient
    import audio
    server, run, O = _library("audioplain")
    c = TestClient(server.app)
    for raw, plain in [("Invalid document: cannot encode object: bytearray(b'\\xff')", audio.NOT_MADE),
                       ('The reading couldn\'t be drafted just now. Please try again in a minute. (gemini-flash-latest: 503 { "error"', audio.NOT_DRAFTED),
                       ("The voice service is busy or unavailable. tts/Charon: 503", audio.NO_VOICE),
                       ("This issue has no readable text yet.", "This issue has no readable text yet.")]:
        run(server.db.audio.update_one({"library_id": "L1", "flipbook_id": "F12"}, {"$set": {"status": "failed", "error": raw}}, upsert=True))
        assert c.get("/api/libraries/L1/audio/queue", headers=O).json()["items"][0]["error"] == plain
        assert c.get("/api/libraries/L1/items/F12/audio", headers=O).json()["error"] == plain
