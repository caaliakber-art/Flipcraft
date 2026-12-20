# Audio: the whole issue read page by page (podcast), and the voice is given only the approved words.
import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from test_share_notices import setup  # noqa: E402


def test_cue_read_aloud_is_made_again_then_dropped():
    import audio
    import base64
    sent, said = [], ["Say in a calm natural Indian English accent, from first January", "Say in a calm accent", "unused"]

    class R:
        status_code = 200
        def __init__(self, body):
            self.body = body
        def json(self):
            return self.body

    class C:
        async def post(self, url, json=None, headers=None):
            parts = json["contents"][0]["parts"]
            if "inlineData" in parts[0]:  # the check listening to the start of the part
                return R({"candidates": [{"content": {"parts": [{"text": said.pop(0)}]}}]})
            sent.append(parts[0]["text"])
            return R({"candidates": [{"content": {"parts": [{"inlineData": {"data": base64.b64encode(b"\x00\x00" * 10).decode()}}]}}]})
    os.environ["GEMINI_API_KEY"] = "k"
    words = "From first January every e-way bill has a new number."
    asyncio.new_event_loop().run_until_complete(audio.speak(words, C(), ["v"]))
    assert len(sent) == 3 and sent[0].endswith(words) and "accent" in sent[0] and sent[2] == words  # last try: the words alone
    assert not any("aloud" in x.lower() or "tone" in x.lower() for x in sent)


def test_cue_kept_when_not_spoken():
    import audio
    import base64
    sent = []

    class R:
        status_code = 200
        def __init__(self, body):
            self.body = body
        def json(self):
            return self.body

    class C:
        async def post(self, url, json=None, headers=None):
            parts = json["contents"][0]["parts"]
            if "inlineData" in parts[0]:
                return R({"candidates": [{"content": {"parts": [{"text": "From first January every e-way bill"}]}}]})
            sent.append(parts[0]["text"])
            return R({"candidates": [{"content": {"parts": [{"inlineData": {"data": base64.b64encode(b"\x00\x00" * 10).decode()}}]}}]})
    os.environ["GEMINI_API_KEY"] = "k"
    asyncio.new_event_loop().run_until_complete(audio.speak("From first January every e-way bill has a new number.", C(), ["v"]))
    assert len(sent) == 1


def test_reading_draft_and_public_kind():
    server, run = setup("reading")
    from fastapi.testclient import TestClient

    async def fake(pages, **kw):
        return [{"title": "E-way bills", "page": 1, "text": "E-way bills. From first January..."}, {"title": "TDS on rent", "page": 3, "text": "TDS on rent..."}]
    import audio
    audio.draft_reading = fake
    c = TestClient(server.app)
    O = {"Authorization": "Bearer " + server.make_token("u1", "1")}
    d = c.post("/api/libraries/L1/items/F12/audio/draft", params={"kind": "reading"}, headers=O).json()
    assert d["kind"] == "reading" and [s["page"] for s in d["script"]] == [1, 3]
    # long issues: more than the old 16-part limit can be approved
    many = {"sections": [{"title": f"Page {i}", "page": i, "text": "Text."} for i in range(40)]}
    assert c.put("/api/libraries/L1/items/F12/audio/script", headers=O, json=many).status_code == 200
    run(server.db.audio.update_one({"library_id": "L1", "flipbook_id": "F12"}, {"$set": {"path": "a.mp3", "duration": 600, "chapters": [{"title": "E-way bills", "page": 1, "start": 0}]}}))
    run(server.db.flipbooks.update_one({"id": "F12"}, {"$set": {"title": "Communique"}}))
    lib = c.get("/api/public/libraries/c").json()
    assert lib["items"][0]["audio"]["kind"] == "reading"


def test_render_reports_progress_and_encodes_as_it_goes():
    import audio

    async def fake_speak(text, client, voices=None):
        return b"\x00\x00" * audio.RATE  # one second
    async def no_voices(client):
        return ["v"]
    audio.speak, audio.pick_voices = fake_speak, no_voices
    os.environ["GEMINI_API_KEY"] = "k"
    seen = []

    async def prog(done, total):
        seen.append((done, total))
    orig = asyncio.sleep
    async def quick(_):
        await orig(0)
    audio.asyncio.sleep = quick
    try:
        out = asyncio.new_event_loop().run_until_complete(audio.render([{"title": "A", "page": 0, "text": "a"}, {"title": "B", "page": 1, "text": "b"}], prog))
    finally:
        audio.asyncio.sleep = orig
    assert seen == [(1, 2), (2, 2)] and len(out["mp3"]) > 1000 and [c["page"] for c in out["chapters"]] == [0, 1] and out["chapters"][1]["start"] > 1.5
