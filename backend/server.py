from fastapi import FastAPI, APIRouter, UploadFile, File, Form, Header, HTTPException, BackgroundTasks, Request, Depends, Query
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError
from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Dict, List, Literal, Optional
from pathlib import Path
from datetime import datetime, timedelta, timezone
import asyncio
import gc
import shutil
import hashlib
import json
import logging
import os
import re
import time
import uuid

import pymupdf as fitz
from toc import parse_toc
import ask as ask_mod
import invites
import lens as lens_mod
import milestones
import personal
import push
import signals
from covermask import cover_mask
from readtext import paragraphs
import bcrypt
import jwt
import secrets
from html import escape as html_escape
import boto3
from botocore.config import Config as BotoConfig

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

client = AsyncIOMotorClient(os.environ['MONGO_URL'])
db = client[os.environ['DB_NAME']]

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

# S3-compatible storage (Backblaze B2 by default; works with Cloudflare R2 too)
# B2 endpoint looks like https://s3.us-west-004.backblazeb2.com and its region is the middle part (us-west-004)
S3_ENDPOINT = os.environ.get("S3_ENDPOINT", "").strip()
if S3_ENDPOINT and not S3_ENDPOINT.startswith(("http://", "https://")):
    S3_ENDPOINT = "https://" + S3_ENDPOINT
S3_REGION = os.environ.get("S3_REGION") or (re.search(r"s3\.([a-z0-9-]+)\.backblazeb2\.com", S3_ENDPOINT) or [None, "auto"])[1]
S3_BUCKET = os.environ.get("S3_BUCKET", "flipcraft")
store = boto3.client(
    "s3",
    endpoint_url=S3_ENDPOINT or None,
    aws_access_key_id=os.environ.get("S3_KEY_ID"),
    aws_secret_access_key=os.environ.get("S3_SECRET_KEY"),
    region_name=S3_REGION,
    config=BotoConfig(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
)
APP_NAME = "flipcraft"
CACHE_DIR = Path("/tmp/flipcraft_cache")
CACHE_DIR.mkdir(parents=True, exist_ok=True)

MAX_PDF = 100 * 1024 * 1024
MAX_VIDEO = 300 * 1024 * 1024
MAX_IMAGE = 15 * 1024 * 1024
IMAGE_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg"}
VIDEO_TYPES = {"video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv"}


def put_object(path: str, data: bytes, content_type: str) -> dict:
    store.put_object(Bucket=S3_BUCKET, Key=path, Body=data, ContentType=content_type)
    return {"path": path, "size": len(data)}


def download_to(path: str, dest: Path):
    """One GET per file. (boto3's download_file adds a HEAD first and splits big files
    into several ranged GETs, each counted against the storage provider's daily cap.)"""
    tmp = dest.with_suffix(f".{uuid.uuid4().hex}.part")
    try:
        body = store.get_object(Bucket=S3_BUCKET, Key=path)["Body"]
        with open(tmp, "wb") as out:
            for chunk in iter(lambda: body.read(1024 * 1024), b""):
                out.write(chunk)
        tmp.rename(dest)
    finally:
        tmp.unlink(missing_ok=True)


def now_iso():
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------- accounts
# Each customer is a workspace. Everything a workspace owns (flipbooks, files,
# branding, stats) is tagged owner_hash = "ws:<workspace id>".

TERMS_VERSION = "2026-10-26"
TOKEN_DAYS = 30
JWT_SECRET: Optional[str] = os.environ.get("JWT_SECRET") or None

PLANS = {
    "free":     {"label": "Free",      "flipbooks": 3,    "libraries": 0, "embed": True, "ai_search": False, "storage_mb": 200,   "remove_badge": False},
    "premium":  {"label": "Premium",   "flipbooks": 50,   "libraries": 3, "embed": True, "ai_search": True,  "storage_mb": 5000,  "remove_badge": True},
    "pro_plus": {"label": "Pro Plus",  "flipbooks": None, "libraries": None, "embed": True, "ai_search": True, "storage_mb": 50000, "remove_badge": True},
    "demo":     {"label": "Free demo", "flipbooks": None, "libraries": None, "embed": True, "ai_search": True, "storage_mb": 50000, "remove_badge": False},
}
# Accounts that get the full-feature demo plan on sign-up (comma separated emails)
DEMO_ACCOUNTS = {e.strip().lower() for e in os.environ.get("DEMO_ACCOUNTS", "").split(",") if e.strip()}
# Accounts are created by a workspace owner (Team, in the dashboard); strangers can only
# request access. Set SIGNUP_OPEN=true when FlipCraft opens to other firms.
SIGNUP_OPEN = os.environ.get("SIGNUP_OPEN", "").strip().lower() in ("1", "true", "yes")


def ws_owner(workspace_id: str) -> str:
    return f"ws:{workspace_id}"


def make_token(user_id: str, workspace_id: str) -> str:
    exp = datetime.now(timezone.utc) + timedelta(days=TOKEN_DAYS)
    return jwt.encode({"uid": user_id, "ws": workspace_id, "exp": exp}, JWT_SECRET, algorithm="HS256")


def read_token(authorization: Optional[str]) -> Optional[dict]:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    try:
        return jwt.decode(authorization[7:].strip(), JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


async def member_of(authorization: Optional[str]) -> tuple:
    """The signed-in colleague's membership. Checked on every request, so someone removed
    from the Team page loses access at once instead of when their 30-day sign-in runs out."""
    claims = read_token(authorization)
    if not claims or not claims.get("uid") or not claims.get("ws"):
        raise HTTPException(status_code=401, detail="Please sign in again")
    m = await db.members.find_one({"workspace_id": claims["ws"], "user_id": claims["uid"]}, {"_id": 0})
    if not m:
        raise HTTPException(status_code=401, detail="Please sign in again")
    issues_only(m)
    return claims, m


def issues_only(m: dict) -> None:
    """Someone who responds for SDU answers comments; the issues themselves are for the team
    that makes them. Every request that reads or changes an issue in the dashboard passes here."""
    if m.get("comments_only") and m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Your access is for answering comments. Ask the owner if you need to work on issues.")


async def require_owner(authorization: Optional[str] = Header(None)) -> str:
    claims, _ = await member_of(authorization)
    return ws_owner(claims["ws"])


def sees_reader_data(m: dict) -> bool:
    """Readers' emails, reading history and questions, and deleting issues: the workspace
    owner and colleagues at Manager or Senior leadership access only."""
    return m.get("role") == "owner" or m.get("level") in ("manager", "partner")


async def require_manager(authorization: Optional[str] = Header(None)) -> str:
    claims, m = await member_of(authorization)
    if not sees_reader_data(m):
        raise HTTPException(status_code=403, detail="Only the workspace owner and managers can do this.")
    return ws_owner(claims["ws"])


# ---- preparers: the communique team's own level, between a responder and the full dashboard. A preparer
# uploads and edits issues, answers comments and writes Prime pieces for the clients they look after.
# Everything else is closed: this list says what is open, so a new address is closed to them until added here.
PREPARER_OPEN = {
    "GET /", "GET /health", "GET /auth/me", "POST /auth/login", "POST /auth/signup", "POST /auth/forgot", "POST /auth/reset", "POST /auth/password",
    "POST /auth/request-access",
    # their own designation, areas, bell and notifications
    "PUT /team/me", "GET /team/areas", "PUT /team/{uid}/areas", "GET /team/alerts", "POST /team/alerts/seen",
    "GET /push/key", "POST /team/push", "POST /team/push/status", "POST /team/push/off",
    # issues: add and edit, never take away (update_library checks what is sent)
    "POST /flipbooks", "GET /flipbooks/{fid}", "PUT /flipbooks/{fid}", "POST /flipbooks/{fid}/track", "POST /media",
    "GET /libraries", "GET /libraries/{lid}", "PUT /libraries/{lid}", "POST /libraries/{lid}/items",
    "GET /libraries/{lid}/items/{fid}/deadline-suggestions",
    "GET /libraries/{lid}/items/{fid}/lens", "POST /libraries/{lid}/items/{fid}/lens/make", "PUT /libraries/{lid}/items/{fid}/lens/card",
    "GET /libraries/{lid}/items/{fid}/audio", "POST /libraries/{lid}/items/{fid}/audio/draft", "PUT /libraries/{lid}/items/{fid}/audio/script",
    "POST /libraries/{lid}/items/{fid}/audio/approve", "POST /libraries/{lid}/items/{fid}/audio/upload", "PUT /libraries/{lid}/items/{fid}/audio/chapters",
    # comments
    "GET /libraries/{lid}/threads", "POST /libraries/{lid}/comments/{cid}/assign", "POST /libraries/{lid}/comments/{cid}/done",
    "POST /libraries/{lid}/comments/{cid}/moderate",
    # Prime: prime_gate lets them through only for their own clients, and only while the level is switched on
    "GET /libraries/{lid}/notes", "POST /libraries/{lid}/notes/{sid}/draft", "PUT /libraries/{lid}/notes/{sid}",
    "PUT /libraries/{lid}/material/{scope}/{key}", "POST /libraries/{lid}/material/{scope}/{key}/files", "DELETE /libraries/{lid}/material/{scope}/{key}/files/{fid}",
    "PUT /libraries/{lid}/prime/{sid}/month", "POST /libraries/{lid}/prime/{sid}/month/files", "DELETE /libraries/{lid}/prime/{sid}/month/files/{fid}",
    "POST /libraries/{lid}/prepared/draft-waiting", "POST /libraries/{lid}/prepared/{sid}/draft", "PUT /libraries/{lid}/prepared/{sid}",
    # what anyone on the internet can open
    "GET /share/{slug}", "GET /og/{slug}.{ext}", "GET /og/reel/{rid}.jpg", "GET /icon/{slug}/{size}.png", "GET /manifest/{slug}.webmanifest",
    "GET /ics/{slug}/{fid}.ics", "GET /logo/{slug}/white.png", "GET /unsubscribe/{sid}/{token}", "GET /files/{path:path}",
}


def is_preparer(m: dict) -> bool:
    return bool(m.get("preparer")) and m.get("role") != "owner"


async def preparer_door(request: Request) -> None:
    path = getattr(request.scope.get("route"), "path", "")
    if path.startswith("/api/public/"):  # the reader's site
        return
    claims = read_token(request.headers.get("authorization"))
    if not claims or f"{request.method} {path[len('/api'):]}" in PREPARER_OPEN:
        return
    m = await db.members.find_one({"workspace_id": claims.get("ws"), "user_id": claims.get("uid")}, {"_id": 0, "role": 1, "preparer": 1})
    if m and is_preparer(m):
        raise HTTPException(status_code=403, detail="Your access is for preparing issues and answering comments. Ask the owner if you need more.")


async def preparers_on(ws: str) -> bool:
    """Whether the Preparer level is in use. Off until the workspace's owner who sees Prime turns it on."""
    return bool((await db.workspaces.find_one({"id": ws}, {"_id": 0, "preparers_on": 1}) or {}).get("preparers_on"))


# Who sees which readers are Prime: the workspace's first owner, and anyone that person (or another
# such colleague) ticks on the Team page. Everyone else sees a Prime reader as an ordinary reader.
async def sees_prime(m: dict) -> bool:
    if is_preparer(m):  # only the clients they look after, through prime_gate; never the list
        return False
    if m.get("sees_prime") is not None:
        return bool(m["sees_prime"])
    ws = await db.workspaces.find_one({"id": m.get("workspace_id")}, {"_id": 0, "owner_user_id": 1}) or {}
    if not ws.get("owner_user_id"):  # an older workspace that never recorded who made it: its owners
        return m.get("role") == "owner"
    return bool(m.get("user_id")) and m.get("user_id") == ws.get("owner_user_id")


async def prime_of(authorization) -> bool:
    """Whether the colleague behind this request sees Prime. A direct call from the server's own code passes no header."""
    if not isinstance(authorization, str):
        return True
    _, m = await member_of(authorization)
    return await sees_prime(m)


async def require_prime(authorization: Optional[str] = Header(None)) -> str:
    claims, m = await member_of(authorization)
    if not await sees_prime(m):
        raise HTTPException(status_code=403, detail="Only the colleagues chosen on the Team page see Prime.")
    return ws_owner(claims["ws"])


def hide_prime(sub: dict) -> dict:
    """A reader as someone who doesn't see Prime gets them: no Prime switch, cards or limit."""
    return {k: v for k, v in sub.items() if k not in ("personal", "personal_cap")}


def optional_owner(authorization: Optional[str]) -> Optional[str]:
    claims = read_token(authorization)
    return ws_owner(claims["ws"]) if claims else None


# ---- archive readers: the latest issue is open to everyone; older ones ask for a name
# and email once. A reader token (separate from staff sign-in) remembers them.
READER_DAYS = 365


# How a reader session began. Proof that the reader is the person behind the email: their personal
# invitation link, a sign-in link mailed to that address, or a password on an account that has shown
# such proof once (or that the team set up for them). A typed or mailed address never is, so it never
# opens what the team prepared for one person (Prime). A link from the desk to another device is
# exactly as strong as the session that made it.
PROOF_VIA = {"invite", "inbox"}


def make_reader_token(sid: str, lid: str, own: bool = True, via: str = "form", iat: Optional[float] = None) -> str:
    """own is False when the email typed into a form was already on file: whoever typed it
    can read on, but doesn't get the topics that person's own reading has shown."""
    now = datetime.now(timezone.utc)
    return jwt.encode({"typ": "reader", "sid": sid, "lib": lid, "own": own, "via": via, "iat": int(iat if iat is not None else now.timestamp()),
                       "exp": now + timedelta(days=READER_DAYS)}, JWT_SECRET, algorithm="HS256")


def session_of(rd: Optional[dict], sub: Optional[dict]) -> Optional[dict]:
    """What a reader token may do for this reader: None when it no longer counts. A typed or mailed
    session from before the reader was personally invited, or made Prime, gains nothing from it."""
    if not rd or not sub or rd.get("sid") != sub.get("id"):
        return None
    via = rd.get("via")
    # a password counts from the moment the account showed proof, never for sessions from before it
    strong = via in PROOF_VIA or (via == "password" and bool(sub.get("proven_from")) and (rd.get("iat") or 0) >= sub["proven_from"])
    if via not in PROOF_VIA and via != "password" and sub.get("sessions_from") and (rd.get("iat") or 0) < sub["sessions_from"]:
        return None
    return {"own": rd.get("own", True) is not False, "strong": strong}


def proven_now() -> dict:
    """The reader has just shown they are the person behind the email."""
    return {"proven_from": datetime.now(timezone.utc).timestamp()}  # finer than a token's whole seconds


def sessions_restart() -> dict:
    """Set on a reader when only proven sessions should carry on: typed or mailed ones end here."""
    return {"sessions_from": datetime.now(timezone.utc).timestamp()}  # finer than a token's whole seconds


def read_reader(token: Optional[str]) -> Optional[dict]:
    if not token:
        return None
    try:
        c = jwt.decode(token.strip(), JWT_SECRET, algorithms=["HS256"])
        return c if c.get("typ") == "reader" else None
    except jwt.PyJWTError:
        return None


def gate_on(lib: dict) -> bool:
    return lib.get("archive_gate", True) is not False


async def public_fid_of(lib: dict) -> Optional[str]:
    """The newest ready monthly issue: the one anyone can read."""
    monthly = [i for i in sort_items(lib.get("items", [])) if shelf_of(i) == "monthly"]
    ready = {b["id"] async for b in db.flipbooks.find({"id": {"$in": [i["flipbook_id"] for i in monthly]}, "status": "ready", "is_deleted": False}, {"_id": 0, "id": 1})}
    return next((i["flipbook_id"] for i in monthly if i["flipbook_id"] in ready), None)


def known_reader(lib: dict, token: Optional[str]) -> bool:
    """A registered reader of this library. Opening past issues to everyone (archive_gate off)
    opens the pages only: what the AI writes still comes with registering."""
    c = read_reader(token)
    return bool(c and c.get("lib") == lib["id"])


LENS_SAMPLE = 1  # industry briefs a visitor reads in full before registering


def lens_preview(cards: List[dict], known: bool) -> List[dict]:
    """Registered readers get every brief. A visitor reads the most relevant one in full and
    sees the headlines of the rest, so they know what registering brings."""
    if known:
        return cards
    return [c if i < LENS_SAMPLE else {**c, "brief": "", "locked": True} for i, c in enumerate(cards)]


async def is_colleague(lib: dict, authorization: Optional[str]) -> bool:
    """Signed in to this library's dashboard, and still on the team."""
    c = read_token(authorization)
    return bool(c and c.get("uid") and ws_owner(c.get("ws", "")) == lib["owner_hash"]
                and await db.members.find_one({"workspace_id": c["ws"], "user_id": c["uid"]}, {"_id": 1}))


async def is_owner(lib: dict, authorization: Optional[str]) -> bool:
    c = read_token(authorization)
    return bool(c and c.get("uid") and ws_owner(c.get("ws", "")) == lib["owner_hash"]
                and await db.members.find_one({"workspace_id": c["ws"], "user_id": c["uid"], "role": "owner"}, {"_id": 1}))


async def is_in(lib: dict, reader: Optional[str], authorization: Optional[str] = None) -> bool:
    """Whether this visitor may read a library that is open by invitation."""
    if not lib.get("invite_only"):
        return True
    rd = read_reader(reader)
    if rd and rd.get("lib") == lib["id"]:
        sub = await db.subscribers.find_one({"library_id": lib["id"], "id": rd["sid"]},
                                            {"_id": 0, "id": 1, "created_at": 1, "invited_at": 1, "access_off": 1, "password_hash": 1, "sessions_from": 1, "proven_from": 1})
        ses = session_of(rd, sub)
        if ses and invites.may_read(lib, sub, ses["own"]):
            return True
    return await is_colleague(lib, authorization)


# What still answers a visitor without an invitation: the way in, their own account, and the
# one item a shared link opens. Every other reader address, new ones included, needs to be let in.
DOOR_OPEN = {"", "/register", "/link", "/handoff", "/desk/email", "/password", "/me", "/pulse",
             "/invite", "/invite/{code}", "/invite/{code}/open", "/invite/{code}/password", "/invite-request", "/shared/{code}",
             "/push", "/push/status", "/push/off"}
PUBLIC_LIB = "/api/public/libraries/{slug}"
DOOR_TTL = 15
door_cache: Dict[str, tuple] = {}  # slug -> (when, database, the few fields the door needs)


async def door(request: Request) -> None:
    path = getattr(request.scope.get("route"), "path", "")
    if not path.startswith(PUBLIC_LIB) or path[len(PUBLIC_LIB):] in DOOR_OPEN:
        return
    slug = request.path_params["slug"]
    hit = door_cache.get(slug)
    if not hit or hit[1] is not db or time.monotonic() - hit[0] > DOOR_TTL:
        lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1, "invite_only": 1, "invite_since": 1, "invites": 1})
        hit = door_cache[slug] = (time.monotonic(), db, lib)
    h = request.headers
    # the PDF is a plain link, so its reader arrives in the address instead of a header
    if hit[2] and not await is_in(hit[2], h.get("x-reader") or request.query_params.get("t"), h.get("authorization")):
        raise HTTPException(status_code=401, detail="invite_only")


async def ai_shut(lib: dict, fid: str, reader: Optional[str], authorization: Optional[str]) -> bool:
    """Whether a past issue's cards, written by AI on request, are kept from this visitor."""
    if lib.get("invite_only"):
        return bool(await gate_for(fid, reader, authorization))
    return not known_reader(lib, reader)


async def gate_for(fid: str, reader: Optional[str], authorization: Optional[str] = None) -> Optional[dict]:
    """The library that locks this issue for this visitor, or None if they may read it."""
    lib = await db.libraries.find_one({"items.flipbook_id": fid, "is_deleted": False}, {"_id": 0})
    if lib and lib.get("invite_only"):
        return None if await is_in(lib, reader, authorization) else lib
    if not lib or not gate_on(lib) or fid == await public_fid_of(lib):
        return None
    c = read_reader(reader)
    if c and c.get("lib") == lib["id"]:
        return None
    return lib


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "workspace"


class SignupIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=8, max_length=128)
    workspace: str = Field(min_length=1, max_length=80)
    accept_terms: bool

    @field_validator("accept_terms")
    @classmethod
    def must_accept(cls, v):
        if not v:
            raise ValueError("Please accept the Terms of Service and Privacy Policy")
        return v


class LoginIn(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(max_length=128)


async def account_view(user: dict, ws: dict) -> dict:
    plan = PLANS.get(ws.get("plan", "free"), PLANS["free"])
    m = await db.members.find_one({"workspace_id": ws["id"], "user_id": user["id"]}, {"_id": 0, "role": 1, "comments_only": 1, "preparer": 1, "sees_prime": 1, "user_id": 1, "workspace_id": 1}) or {}
    only = bool(m.get("comments_only")) and m.get("role") != "owner"
    lib = await db.libraries.find_one({"owner_hash": ws_owner(ws["id"]), "is_deleted": False}, {"_id": 0, "id": 1, "slug": 1, "title": 1}) if only else None
    return {
        "preparer": is_preparer(m), "prepares_prime": is_preparer(m) and await works_prime(m),
        "comments_only": only, "library": lib,  # all that someone who only answers comments can open
        "user": {"id": user["id"], "name": user["name"], "email": user["email"], "role": m.get("role", "member"),
                 "is_admin": user["email"] in DEMO_ACCOUNTS, "must_change": bool(user.get("must_change")),
                 "sees_prime": await sees_prime(m) if m else False},
        "workspace": {"id": ws["id"], "name": ws["name"], "slug": ws["slug"], "plan": ws.get("plan", "free"), "plan_label": plan["label"], "limits": plan},
    }


async def store_file(data: bytes, content_type: str, ext: str, folder: str, ohash: str, name: str = "", private: bool = False) -> str:
    path = f"{APP_NAME}/{folder}/{uuid.uuid4()}.{ext}"
    result = await asyncio.to_thread(put_object, path, data, content_type)
    await db.files.insert_one({
        "id": str(uuid.uuid4()), "storage_path": result["path"], "original_filename": name,
        "content_type": content_type, "size": result.get("size", len(data)), "owner_hash": ohash,
        "private": private, "is_deleted": False, "created_at": now_iso(),
    })
    return result["path"]


def client_ip(request) -> str:
    """The visitor's address as Render's edge saw it. The first X-Forwarded-For entry is
    whatever the browser sent and can be faked, so it is never trusted on its own."""
    h = request.headers
    for name in ("cf-connecting-ip", "true-client-ip"):
        if h.get(name):
            return h[name].strip()
    xff = [p.strip() for p in (h.get("x-forwarded-for") or "").split(",") if p.strip()]
    if xff:
        return xff[-1]
    return request.client.host if request.client else ""


async def over_limit(key: str, limit: int, window_s: int) -> bool:
    """Counts hits in MongoDB (survives restarts); old hits expire on their own."""
    now = datetime.now(timezone.utc)
    n = await db.hits.count_documents({"k": key, "at": {"$gt": now - timedelta(seconds=window_s)}})
    if n >= limit:
        return True
    await db.hits.insert_one({"k": key, "at": now})
    return False


app = FastAPI()
api = APIRouter(prefix="/api", dependencies=[Depends(door), Depends(preparer_door)])


class Brand(BaseModel):
    name: str = Field("", max_length=80)
    logo: str = Field("", max_length=500)
    color: str = Field("#3B82F6", max_length=9)
    color2: str = Field("#44546A", max_length=9)
    website: str = Field("", max_length=500)
    font: Literal["Inter", "Roboto", "Georgia"] = "Inter"
    theme: Literal["dark", "light"] = "dark"
    stripe: str = Field("", max_length=500)
    footer: str = Field("", max_length=200)
    contact: str = Field("", max_length=200)  # where readers write: privacy requests, a lost password, a conversation

    @field_validator("contact")
    @classmethod
    def check_contact(cls, v):
        v = v.strip()
        if v and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", v):
            raise ValueError("Contact must be an email address")
        return v

    @field_validator("color", "color2")
    @classmethod
    def check_color(cls, v):
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", v):
            raise ValueError("Color must be like #1A2B3C")
        return v

    @field_validator("website")
    @classmethod
    def check_site(cls, v):
        if v and not re.match(r"^https?://", v):
            raise ValueError("Website must start with http:// or https://")
        return v


def sniff_ok(data: bytes, ext: str) -> bool:
    head = data[:64]
    checks = {
        "jpg": head.startswith(b"\xff\xd8\xff"), "png": head.startswith(b"\x89PNG"), "gif": head.startswith(b"GIF8"),
        "webp": head[:4] == b"RIFF" and head[8:12] == b"WEBP", "svg": b"<svg" in data[:2048].lower(),
        "mp4": head[4:8] == b"ftyp", "mov": head[4:8] in (b"ftyp", b"moov", b"wide", b"mdat", b"free"),
        "webm": head.startswith(b"\x1a\x45\xdf\xa3"), "ogv": head.startswith(b"OggS"),
    }
    return checks.get(ext, False)


class Overlay(BaseModel):
    id: str = Field(max_length=64)
    page: int = Field(ge=0)
    type: Literal["video", "youtube", "image", "link"]
    x: float = Field(ge=0, le=100)
    y: float = Field(ge=0, le=100)
    w: float = Field(gt=0, le=100)
    h: float = Field(gt=0, le=100)
    src: str = Field("", max_length=1000)
    url: str = Field("", max_length=1000)
    label: str = Field("", max_length=200)
    autoplay: bool = False
    @field_validator("url")
    @classmethod
    def check_url(cls, v):
        if v and not re.match(r"^(https?://|mailto:|tel:)", v):
            raise ValueError("Links must start with http://, https://, mailto: or tel:")
        return v

    @model_validator(mode="after")
    def check_src(self):
        if self.type == "youtube" and not re.match(r"^https?://(www\.|m\.)?(youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)/", self.src):
            raise ValueError("Video links must be from YouTube or Vimeo")
        if self.type in ("image", "video") and not self.src.startswith(f"{APP_NAME}/media/"):
            raise ValueError("Media must be uploaded first")
        return self


class FlipbookUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=150)
    overlays: Optional[List[Overlay]] = None
    sound: Optional[bool] = None
    hard_cover: Optional[bool] = None
    download: Optional[Literal["off", "free", "email"]] = None


class TrackEvent(BaseModel):
    visitor: str = Field(pattern=r"^[a-f0-9]{16,64}$")
    pages: List[int] = Field(default_factory=list, max_length=2)
    open: bool = False
    source: Literal["link", "embed"] = "link"
    durations: Dict[int, float] = Field(default_factory=dict, max_length=4)
    finished: bool = False
    tz: str = Field("", max_length=64)
    seconds: float = Field(0, ge=0, le=120)
    channel: str = Field("", max_length=20)
    reader: str = Field("", max_length=600)
    device: Literal["phone", "tablet", "laptop", ""] = ""


class LeadIn(BaseModel):
    visitor: str = Field(pattern=r"^[a-f0-9]{16,64}$")
    email: str = Field(max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    name: str = Field("", max_length=120)


def public_view(fb: dict, brand: Optional[dict]) -> dict:
    return {
        "id": fb["id"], "title": fb["title"], "status": fb["status"], "error": fb.get("error"),
        "page_count": fb.get("page_count", 0), "pages_done": fb.get("pages_done", 0),
        "pages": fb.get("pages", []), "thumbs": fb.get("thumbs", []),
        "page_width": fb.get("page_width", 0), "page_height": fb.get("page_height", 0),
        "overlays": fb.get("overlays", []), "sound": fb.get("sound", True), "hard_cover": fb.get("hard_cover", True),
        "toc": fb.get("toc", []),
        "download": fb.get("download", "off") if fb.get("pdf_path") else "off", "has_pdf": bool(fb.get("pdf_path")),
        "created_at": fb["created_at"], "updated_at": fb.get("updated_at", fb["created_at"]),
        "brand": Brand(**brand).model_dump() if brand else Brand().model_dump(),
    }


async def get_brand(ohash: str):
    return await db.brands.find_one({"owner_hash": ohash}, {"_id": 0, "owner_hash": 0})


async def owned_flipbook(fid: str, ohash: str) -> dict:
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0})
    if not fb or fb["owner_hash"] != ohash:
        raise HTTPException(status_code=404, detail="Flipbook not found")
    return fb


# One conversion at a time keeps memory low on small servers when many PDFs arrive together.
convert_lock = asyncio.Semaphore(int(os.environ.get("CONVERT_CONCURRENCY", "1")))


async def convert_job(fid: str, ohash: str):
    """One PDF at a time, read back from storage: the upload is saved before conversion
    starts, so a restart (deploy, sleep, low memory) can pick the job up again."""
    async with convert_lock:
        fb = await db.flipbooks.find_one({"id": fid}, {"_id": 0, "pdf_src": 1, "status": 1})
        if not fb or fb.get("status") != "processing":
            return
        if not fb.get("pdf_src"):
            await db.flipbooks.update_one({"id": fid}, {"$set": {"status": "failed", "error": INTERRUPTED}})
            return
        local = CACHE_DIR / f"src-{fid}.pdf"
        try:
            if not local.exists():
                await asyncio.to_thread(download_to, fb["pdf_src"], local)
        except Exception as e:
            logger.exception("Could not read stored PDF")
            await db.flipbooks.update_one({"id": fid}, {"$set": {"status": "failed", "error": f"Stored PDF could not be read: {e}"[:300]}})
            return
        try:
            await _convert(fid, str(local), ohash, pdf_path=fb["pdf_src"])
        finally:
            local.unlink(missing_ok=True)
            fitz.TOOLS.store_shrink(100)
            gc.collect()


INTERRUPTED = "The upload was interrupted before it finished. Please remove it and upload the PDF again."


# Page images are 2000 px wide so text stays sharp when readers zoom or use the magnifier.
RENDER_V = 2
PAGE_PX = 2000


def render_page(page) -> dict:
    """Image, thumbnail, text, word boxes (for search highlights) and paragraphs (for Read as text)."""
    zoom = PAGE_PX / max(page.rect.width, 1)
    img = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False).tobytes("jpeg", jpg_quality=82)
    tz = 260 / max(page.rect.width, 1)
    th = page.get_pixmap(matrix=fitz.Matrix(tz, tz), alpha=False).tobytes("jpeg", jpg_quality=70)
    w, h = max(page.rect.width, 1), max(page.rect.height, 1)
    words = page.get_text("words")
    boxes = [[round(x0 / w * 1000), round(y0 / h * 1000), round(x1 / w * 1000), round(y1 / h * 1000)] for x0, y0, x1, y1, *_ in words]
    try:
        paras = paragraphs(page)
    except Exception:
        paras = [re.sub(r"\s+", " ", page.get_text()).strip()]
    return {"img": img, "thumb": th, "text": re.sub(r"\s+", " ", page.get_text()).strip(),
            "words": [x[4] for x in words], "boxes": boxes, "paras": paras}


async def save_page_data(fid: str, i: int, page) -> tuple:
    r = await asyncio.to_thread(render_page, page)
    await db.pagetext.update_one({"flipbook_id": fid, "page": i}, {"$set": {"text": r["text"][:20000]}}, upsert=True)
    await db.pagewords.update_one({"flipbook_id": fid, "page": i}, {"$set": {"t": r["words"][:6000], "b": r["boxes"][:6000], "p": r["paras"][:300]}}, upsert=True)
    return r["img"], r["thumb"]


async def _convert(fid: str, path: str, ohash: str, pdf_path: Optional[str] = None):
    try:
        doc = await asyncio.to_thread(fitz.open, path)
        count = doc.page_count
        rect = doc[0].rect
        try:
            mask = await asyncio.to_thread(cover_mask, doc[0])
        except Exception:
            mask = None
        await db.flipbooks.update_one({"id": fid}, {"$set": {"page_count": count, "page_width": rect.width, "page_height": rect.height, "cover_mask": mask}})
        pages, thumbs = [], []
        for i in range(count):
            img, th = await save_page_data(fid, i, doc[i])
            pages.append(await store_file(img, "image/jpeg", "jpg", f"pages/{fid}", ohash))
            thumbs.append(await store_file(th, "image/jpeg", "jpg", f"pages/{fid}", ohash))
            await db.flipbooks.update_one({"id": fid}, {"$set": {"pages_done": i + 1}})
        try:
            toc = await asyncio.to_thread(parse_toc, doc)
        except Exception:
            toc = []
        doc.close()
        await db.flipbooks.update_one({"id": fid}, {"$set": {"toc": toc}})
        pdf_path = pdf_path or await store_file(Path(path).read_bytes(), "application/pdf", "pdf", f"pages/{fid}", ohash, private=True)
        await db.flipbooks.update_one({"id": fid}, {"$set": {"pages": pages, "thumbs": thumbs, "pdf_path": pdf_path, "status": "ready", "render_v": RENDER_V, "updated_at": now_iso()}})
        if (await db.flipbooks.find_one({"id": fid}, {"is_deleted": 1})).get("is_deleted"):
            await db.files.update_many({"storage_path": {"$regex": f"^{APP_NAME}/pages/{fid}/"}}, {"$set": {"is_deleted": True}})
    except Exception as e:
        logger.exception("PDF conversion failed")
        await db.flipbooks.update_one({"id": fid}, {"$set": {"status": "failed", "error": str(e)[:300]}})


@api.get("/")
async def root():
    return {"message": "FlipCraft API"}


@api.get("/health")
async def health():
    return {"ok": True}


@api.post("/auth/signup")
async def signup(body: SignupIn):
    email = body.email.strip().lower()
    if not SIGNUP_OPEN and email not in DEMO_ACCOUNTS:
        raise HTTPException(status_code=403, detail="FlipCraft is invite-only for now. Please request access.")
    if await db.users.find_one({"email": email}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")
    base = slugify(body.workspace)
    slug, n = base, 1
    while await db.workspaces.find_one({"slug": slug}, {"_id": 1}):
        n += 1
        slug = f"{base}-{n}"
    now = now_iso()
    user = {"id": uuid.uuid4().hex, "name": body.name.strip(), "email": email,
            "password_hash": bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(),
            "terms_version": TERMS_VERSION, "terms_accepted_at": now, "created_at": now}
    ws = {"id": uuid.uuid4().hex, "name": body.workspace.strip(), "slug": slug,
          "plan": "demo" if email in DEMO_ACCOUNTS else "free", "owner_user_id": user["id"], "created_at": now}
    try:
        await db.users.insert_one(dict(user))
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")
    await db.workspaces.insert_one(dict(ws))
    await db.members.insert_one({"workspace_id": ws["id"], "user_id": user["id"], "role": "owner", "created_at": now})
    return {"token": make_token(user["id"], ws["id"]), **(await account_view(user, ws))}


@api.post("/auth/login")
async def login(body: LoginIn, request: Request):
    ip = client_ip(request)
    if await over_limit(f"login:{ip}", 20, 900) or await over_limit(f"login:{body.email.strip().lower()}", 10, 900):
        raise HTTPException(status_code=429, detail="Too many sign-in attempts. Please wait 15 minutes and try again.")
    user = await db.users.find_one({"email": body.email.strip().lower()}, {"_id": 0})
    if not user or not bcrypt.checkpw(body.password.encode(), user["password_hash"].encode()):
        raise HTTPException(status_code=401, detail="Email or password is incorrect")
    member = await db.members.find_one({"user_id": user["id"]}, {"_id": 0})
    ws = await db.workspaces.find_one({"id": member["workspace_id"]}, {"_id": 0}) if member else None
    if not ws:
        raise HTTPException(status_code=403, detail="No workspace is linked to this account")
    return {"token": make_token(user["id"], ws["id"]), **(await account_view(user, ws))}


# ---- forgot password: a single-use link, valid 30 minutes, emailed through Brevo
class ForgotIn(BaseModel):
    email: str = Field(max_length=200)


class ResetIn(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    password: str = Field(min_length=8, max_length=128)


def mail_ready() -> bool:
    return bool(EMAIL_FROM and (BREVO_KEY or os.environ.get("RESEND_API_KEY")))


async def send_email(to: str, subject: str, html: str, text: str, name: str = "") -> bool:
    """Single emails (password resets). Works with Brevo or Resend, whichever key is set."""
    if not mail_ready():
        return False
    import httpx
    resend = os.environ.get("RESEND_API_KEY", "").strip()
    if resend and not BREVO_KEY:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.post("https://api.resend.com/emails", headers={"Authorization": f"Bearer {resend}"},
                                  json={"from": f"{EMAIL_FROM_NAME or 'FlipCraft'} <{EMAIL_FROM}>", "to": [to], "subject": subject, "html": html, "text": text})
        if r.status_code >= 300:
            logger.warning("Resend send failed: %s", r.text[:300])
        return r.status_code < 300
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post("https://api.brevo.com/v3/smtp/email", headers={"api-key": BREVO_KEY, "accept": "application/json"},
                              json={"sender": {"email": EMAIL_FROM, "name": EMAIL_FROM_NAME or "FlipCraft"}, "to": [{"email": to, **({"name": name} if name else {})}],
                                    "subject": subject, "htmlContent": html, "textContent": text})
    if r.status_code >= 300:
        logger.warning("Brevo send failed: %s", r.text[:300])
    return r.status_code < 300


@api.post("/auth/forgot")
async def forgot_password(body: ForgotIn, request: Request):
    if not mail_ready():
        raise HTTPException(status_code=503, detail="Password reset by email isn't switched on yet. Please contact your administrator.")
    email = body.email.strip().lower()
    if await over_limit(f"forgot:{client_ip(request)}", 5, 3600) or await over_limit(f"forgot:{email}", 3, 3600):
        raise HTTPException(status_code=429, detail="Too many requests. Please try again in an hour.")
    user = await db.users.find_one({"email": email}, {"_id": 0, "id": 1, "name": 1})
    if user:  # same answer either way, so the form can't be used to discover accounts
        raw = secrets.token_urlsafe(32)
        await db.resets.insert_one({"h": hashlib.sha256(raw.encode()).hexdigest(), "user_id": user["id"], "used": False,
                                    "exp": datetime.now(timezone.utc) + timedelta(minutes=30)})
        link = f"{FRONTEND_URL}/reset?token={raw}"
        first = (user.get("name") or "").split(" ")[0]
        html = f"""<div style="font-family:Roboto,Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0a1626">
<p>Hi{(" " + html_escape(first)) if first else ""},</p><p>Someone asked to reset the password for your FlipCraft account. If it was you, choose a new password here:</p>
<p style="margin:28px 0"><a href="{link}" style="background:#204262;color:#fff;text-decoration:none;padding:12px 24px;border-radius:999px;display:inline-block">Choose a new password</a></p>
<p style="color:#44546a;font-size:13px">The link works once and expires in 30 minutes. If you didn't ask for this, ignore this email; your password stays the same.</p></div>"""
        text = f"Choose a new FlipCraft password: {link}\nThe link works once and expires in 30 minutes. If you didn't ask for this, ignore this email."
        await send_email(email, "Reset your FlipCraft password", html, text, user.get("name") or "")
    return {"ok": True}


@api.post("/auth/reset")
async def reset_password(body: ResetIn):
    h = hashlib.sha256(body.token.encode()).hexdigest()
    rec = await db.resets.find_one({"h": h, "used": False})
    exp = rec and rec["exp"]
    if exp is not None and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if not rec or exp < datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="This reset link has expired or was already used. Please ask for a new one.")
    await db.resets.update_one({"h": h}, {"$set": {"used": True}})
    await db.users.update_one({"id": rec["user_id"]}, {"$set": {"password_hash": bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(), "must_change": False}})
    return {"ok": True}


class AccessRequestIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    organisation: str = Field("", max_length=160)
    message: str = Field("", max_length=1000)
    website: str = Field("", max_length=200)  # honeypot


@api.post("/auth/request-access")
async def request_access(body: AccessRequestIn, request: Request, background: BackgroundTasks):
    if body.website:
        return {"ok": True}
    if await over_limit(f"access:{client_ip(request)}", 5, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    email = body.email.strip().lower()
    await db.access_requests.update_one({"email": email}, {"$set": {
        "name": body.name.strip(), "organisation": body.organisation.strip(), "message": body.message.strip(), "updated_at": now_iso()},
        "$setOnInsert": {"id": uuid.uuid4().hex[:12], "created_at": now_iso()}}, upsert=True)
    req = await db.access_requests.find_one({"email": email}, {"_id": 0, "id": 1})
    background.add_task(tell_access, req["id"], body.name.strip(), " · ".join(x for x in (body.organisation.strip(), email, body.message.strip()) if x))
    return {"ok": True}


async def caller(authorization: Optional[str]) -> tuple:
    claims = read_token(authorization)
    if not claims:
        raise HTTPException(status_code=401, detail="Please sign in again")
    user = await db.users.find_one({"id": claims["uid"]}, {"_id": 0})
    m = await db.members.find_one({"workspace_id": claims["ws"], "user_id": claims["uid"]}, {"_id": 0})
    if not user or not m:
        raise HTTPException(status_code=401, detail="Please sign in again")
    return user, m


def temp_password() -> str:
    words = ["Ledger", "Audit", "Harbor", "Cedar", "Summit", "Delta", "Orbit", "Maple", "Quartz", "Falcon"]
    return f"{secrets.choice(words)}-{secrets.randbelow(9000) + 1000}-{secrets.token_hex(2)}"


class MemberIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    comments_only: bool = False  # responds for SDU: answers comments, but can't open or edit issues


@api.get("/team")
async def team_list(authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    rows = []
    mine_prime = await sees_prime(m)  # only they learn who else sees Prime
    async for x in db.members.find({"workspace_id": m["workspace_id"]}, {"_id": 0}):
        u = await db.users.find_one({"id": x["user_id"]}, {"_id": 0, "id": 1, "name": 1, "email": 1})
        if u:
            rows.append({"user_id": u["id"], "name": u["name"], "email": u["email"], "role": x.get("role", "member"), "created_at": x.get("created_at"), "title": x.get("title", ""), "comments_only": bool(x.get("comments_only")) and x.get("role") != "owner",
                         "level": "partner" if x.get("role") == "owner" else x.get("level", "staff"), "moderator": x.get("role") == "owner" or bool(x.get("moderator")),
                         "preparer": is_preparer(x),
                         **({"sees_prime": await sees_prime(x), "approves_prime": is_preparer(x) and bool(x.get("approves_prime"))} if mine_prime else {})})
    return {"preparers_on": await preparers_on(m["workspace_id"]), "can_switch_preparers": m.get("role") == "owner" and mine_prime,
            "members": rows, "can_manage": m.get("role") == "owner", "me": user["id"], "can_grant_prime": mine_prime}


@api.post("/team")
async def team_add(body: MemberIn, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only the workspace owner can add people")
    email = body.email.strip().lower()
    if await db.users.find_one({"email": email}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="This email already has a FlipCraft account")
    pw = temp_password()
    uid = uuid.uuid4().hex
    await db.users.insert_one({"id": uid, "name": body.name.strip(), "email": email, "password_hash": bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode(),
                               "terms_version": TERMS_VERSION, "created_at": now_iso(), "added_by": user["id"], "must_change": True})
    await db.members.insert_one({"workspace_id": m["workspace_id"], "user_id": uid, "role": "member", "created_at": now_iso(), **({"comments_only": True} if body.comments_only else {})})
    return {"user_id": uid, "email": email, "password": pw}


# addresses that mark a registered reader as a likely colleague; anyone may type one, so it only orders the list
TEAM_DOMAINS = tuple(d.strip().lower() for d in os.environ.get("TEAM_DOMAINS", "sdu.works").split(",") if d.strip())


@api.get("/team/candidates")
async def team_candidates(q: str = "", authorization: Optional[str] = Header(None)):
    """People registered as readers but not on the team, so the owner can tag a colleague without
    typing their details again. Colleagues' addresses come first; other readers show only once
    their name is typed. Owner only: it shows who reads the Communique."""
    user, m = await caller(authorization)
    if m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only the workspace owner can add people")
    q = " ".join(q.split())[:60]
    lids = [x["id"] async for x in db.libraries.find({"owner_hash": ws_owner(m["workspace_id"]), "is_deleted": False}, {"_id": 0, "id": 1})]
    ours = "@(" + "|".join(re.escape(d) for d in TEAM_DOMAINS) + ")$"
    name = {"name": {"$regex": r"(^|\s)" + re.escape(q), "$options": "i"}}
    looks = [{"email": {"$regex": ours, "$options": "i"}, "$or": [name, {"email": {"$regex": "^" + re.escape(q), "$options": "i"}}]}] if TEAM_DOMAINS else []
    if len(q) >= 2:
        looks.append(name)
    out: Dict[str, dict] = {}
    for look in looks:
        async for s in db.subscribers.find({"library_id": {"$in": lids}, **look}, {"_id": 0, "name": 1, "email": 1, "organisation": 1}).sort("name", 1).limit(60):
            email = (s.get("email") or "").lower()
            if len(out) < 6 and email and s.get("name") and email not in out and not await db.users.find_one({"email": email}, {"_id": 1}):
                out[email] = {"name": s["name"], "email": email, "organisation": s.get("organisation", ""), "colleague": email.endswith(tuple("@" + d for d in TEAM_DOMAINS))}
    return list(out.values())


class MemberRoleIn(BaseModel):
    sees_prime: Optional[bool] = None  # sees which readers are Prime; set only by someone who does
    level: Optional[Literal["staff", "manager", "partner"]] = None
    moderator: Optional[bool] = None
    title: Optional[str] = Field(None, max_length=60)
    comments_only: Optional[bool] = None
    preparer: Optional[bool] = None  # prepares issues and their own clients' Prime pieces, nothing else
    approves_prime: Optional[bool] = None  # a preparer named to approve pieces for the clients they look after
    owner: Optional[bool] = None  # a second owner, so the workspace never rests on one login


class TitleIn(BaseModel):
    title: str = Field("", max_length=60)


@api.put("/team/me")
async def team_my_title(body: TitleIn, authorization: Optional[str] = Header(None)):
    """Each colleague sets their own designation, shown beside their comments (Director, Senior Associate...)."""
    user, m = await caller(authorization)
    await db.members.update_one({"workspace_id": m["workspace_id"], "user_id": user["id"]}, {"$set": {"title": " ".join(body.title.split())}})
    return {"ok": True}


class PreparersIn(BaseModel):
    on: bool


@api.put("/team/preparers")
async def team_preparers(body: PreparersIn, authorization: Optional[str] = Header(None)):
    """Turns the Preparer level on or off. It lets preparers see the Prime clients they look after, so only an
    owner who sees Prime decides. Off: nobody new gets the level, and those who have it lose Prime at once."""
    user, m = await caller(authorization)
    if m.get("role") != "owner" or not await sees_prime(m):
        raise HTTPException(status_code=403, detail="Only an owner who sees Prime can switch this")
    await db.workspaces.update_one({"id": m["workspace_id"]}, {"$set": {"preparers_on": body.on}})
    return {"preparers_on": body.on}


@api.put("/team/{uid}")
async def team_role(uid: str, body: MemberRoleIn, authorization: Optional[str] = Header(None)):
    """Who sees which internal comments (staff, manager, partner) and who approves public ones."""
    user, m = await caller(authorization)
    if body.sees_prime is not None or body.approves_prime is not None:
        # Prime visibility is handed out only by someone who has it, and never taken from oneself
        if not await sees_prime(m):
            raise HTTPException(status_code=403, detail="Only a colleague who sees Prime can choose who else does")
        if uid == user["id"]:
            raise HTTPException(status_code=400, detail="You can't change your own Prime access")
        them = await db.members.find_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"_id": 0})
        if not them:
            raise HTTPException(status_code=404, detail="Member not found")
        if body.sees_prime and is_preparer(them):
            raise HTTPException(status_code=400, detail="A preparer sees only the clients they look after. Change their level first.")
        if body.approves_prime and not is_preparer(them):
            raise HTTPException(status_code=400, detail="Only a preparer can be named to approve their own clients' pieces")
        await db.members.update_one({"workspace_id": m["workspace_id"], "user_id": uid},
                                    {"$set": {k: v for k, v in (("sees_prime", body.sees_prime), ("approves_prime", body.approves_prime)) if v is not None}})
        if body.model_dump(exclude_none=True).keys() <= {"sees_prime", "approves_prime"}:
            return {"ok": True}
    if m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only the workspace owner can change roles")
    mem = await db.members.find_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"_id": 0})
    if not mem:
        raise HTTPException(status_code=404, detail="Member not found")
    upd = {} if mem.get("role") == "owner" else {k: v for k, v in (("level", body.level), ("moderator", body.moderator)) if v is not None}
    if body.comments_only is not None and mem.get("role") != "owner":
        upd["comments_only"] = body.comments_only
        if body.comments_only:
            upd["level"] = "staff"  # readers' details are for managers
            upd["preparer"] = False
    if body.preparer is not None and mem.get("role") != "owner":
        if body.preparer and not is_preparer(mem) and not await preparers_on(m["workspace_id"]):
            raise HTTPException(status_code=400, detail="The Preparer level is switched off")
        upd["preparer"] = body.preparer
        if body.preparer:  # Prime access of any other kind ends here, so a later change of level never brings it back by itself
            upd.update({"level": "staff", "comments_only": False, "sees_prime": False})
        upd["approves_prime"] = bool(body.preparer and names_approver(mem))
    elif body.level in ("manager", "partner") and mem.get("role") != "owner":
        upd["preparer"] = False
    if body.owner is not None and uid != user["id"]:
        upd["comments_only"] = False
        upd["preparer"] = False
        upd["role"] = "owner" if body.owner else "member"
        if not body.owner:
            upd["level"] = "partner"
    if body.title is not None:
        upd["title"] = " ".join(body.title.split())
    if upd:
        await db.members.update_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"$set": upd})
    return {"ok": True}


@api.post("/team/{uid}/reset")
async def team_reset(uid: str, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only the workspace owner can reset passwords")
    if not await db.members.find_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"_id": 1}):
        raise HTTPException(status_code=404, detail="Not in your team")
    pw = temp_password()
    await db.users.update_one({"id": uid}, {"$set": {"password_hash": bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode(), "must_change": True}})
    return {"password": pw}


@api.delete("/team/{uid}")
async def team_remove(uid: str, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if m.get("role") != "owner" or uid == user["id"]:
        raise HTTPException(status_code=403, detail="Only the owner can remove people, and not themselves")
    mem = await db.members.find_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"_id": 0})
    if not mem or mem.get("role") == "owner":
        raise HTTPException(status_code=404, detail="Not in your team")
    await db.members.delete_one({"workspace_id": m["workspace_id"], "user_id": uid})
    await db.push_subs.delete_many({"kind": "team", "ws": m["workspace_id"], "uid": uid})
    if not await db.members.find_one({"user_id": uid}, {"_id": 1}):
        await db.users.delete_one({"id": uid})
    return {"ok": True}


class PasswordIn(BaseModel):
    current: str = Field(max_length=128)
    new: str = Field(min_length=8, max_length=128)


@api.post("/auth/password")
async def change_password(body: PasswordIn, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if not bcrypt.checkpw(body.current.encode(), user["password_hash"].encode()):
        raise HTTPException(status_code=400, detail="Your current password is incorrect")
    await db.users.update_one({"id": user["id"]}, {"$set": {"password_hash": bcrypt.hashpw(body.new.encode(), bcrypt.gensalt()).decode(), "must_change": False}})
    return {"ok": True}


@api.get("/admin/requests")
async def access_requests(authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if user["email"] not in DEMO_ACCOUNTS:
        raise HTTPException(status_code=403, detail="Not allowed")
    return await db.access_requests.find({}, {"_id": 0}).sort("created_at", -1).to_list(500)


@api.delete("/admin/requests/{rid}")
async def access_request_delete(rid: str, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if user["email"] not in DEMO_ACCOUNTS:
        raise HTTPException(status_code=403, detail="Not allowed")
    await db.access_requests.delete_one({"id": rid})
    await db.notices.delete_many({"kind": "access", "ref": rid})
    return {"ok": True}


@api.get("/auth/me")
async def me(authorization: Optional[str] = Header(None)):
    claims = read_token(authorization)
    if not claims:
        raise HTTPException(status_code=401, detail="Please sign in again")
    user = await db.users.find_one({"id": claims["uid"]}, {"_id": 0})
    ws = await db.workspaces.find_one({"id": claims["ws"]}, {"_id": 0})
    if not user or not ws:
        raise HTTPException(status_code=401, detail="Please sign in again")
    return await account_view(user, ws)


@api.get("/brand")
async def read_brand(ohash: str = Depends(require_owner)):
    brand = await get_brand(ohash)
    return Brand(**brand).model_dump() if brand else Brand().model_dump()


@api.put("/brand")
async def save_brand(body: Brand, ohash: str = Depends(require_owner)):
    await db.brands.update_one({"owner_hash": ohash}, {"$set": {**body.model_dump(), "owner_hash": ohash}}, upsert=True)
    return body.model_dump()


@api.post("/flipbooks")
async def create_flipbook(background: BackgroundTasks, file: UploadFile = File(...), title: str = Form(""), ohash: str = Depends(require_owner)):
    # Large PDFs stay on disk the whole way (upload, check, storage, conversion), so
    # several big uploads in a row can't run the small server out of memory.
    src = file.file
    head = src.read(5)
    src.seek(0, 2)
    size = src.tell()
    src.seek(0)
    if size > MAX_PDF:
        raise HTTPException(status_code=413, detail="PDF is larger than 100 MB")
    if not head.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Please upload a valid PDF file")
    plan = await workspace_plan(ohash)
    if plan.get("flipbooks") is not None and await db.flipbooks.count_documents({"owner_hash": ohash, "is_deleted": False}) >= plan["flipbooks"]:
        raise HTTPException(status_code=402, detail=f"Your plan allows {plan['flipbooks']} flipbooks. Remove one, or contact us to upgrade.")
    if plan.get("storage_mb") is not None:
        used = sum([f.get("size", 0) async for f in db.files.find({"owner_hash": ohash, "is_deleted": False}, {"_id": 0, "size": 1})])
        if used + size > plan["storage_mb"] * 1024 * 1024:
            raise HTTPException(status_code=402, detail=f"Your plan includes {plan['storage_mb']} MB of storage, which this upload would exceed. Contact us to upgrade.")
    fid = uuid.uuid4().hex[:12]
    local = CACHE_DIR / f"src-{fid}.pdf"
    def save():
        with open(local, "wb") as out:
            shutil.copyfileobj(src, out, 1024 * 1024)
    await asyncio.to_thread(save)
    try:
        def probe_pages():
            with fitz.open(str(local)) as d:
                return d.page_count
        if await asyncio.to_thread(probe_pages) == 0:
            raise ValueError("empty")
    except Exception:
        local.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="This PDF could not be read")
    name = (title or (file.filename or "Untitled").rsplit(".", 1)[0]).strip()[:150] or "Untitled"
    # keep the PDF safe first; the page images are made from this copy
    pdf_src = f"{APP_NAME}/pages/{fid}/{uuid.uuid4()}.pdf"
    await asyncio.to_thread(store.upload_file, str(local), S3_BUCKET, pdf_src, ExtraArgs={"ContentType": "application/pdf"})
    await db.files.insert_one({"id": str(uuid.uuid4()), "storage_path": pdf_src, "original_filename": file.filename or "",
                               "content_type": "application/pdf", "size": size, "owner_hash": ohash, "private": True,
                               "is_deleted": False, "created_at": now_iso()})
    fb = {"id": fid, "title": name, "owner_hash": ohash, "status": "processing", "page_count": 0, "pages_done": 0,
          "pages": [], "thumbs": [], "overlays": [], "sound": True, "is_deleted": False, "created_at": now_iso(), "pdf_src": pdf_src}
    await db.flipbooks.insert_one(dict(fb))
    background.add_task(convert_job, fid, ohash)
    return public_view(fb, await get_brand(ohash))


@api.get("/flipbooks")
async def list_flipbooks(ohash: str = Depends(require_owner)):
    brand = await get_brand(ohash)
    items = await db.flipbooks.find({"owner_hash": ohash, "is_deleted": False}, {"_id": 0}).sort("created_at", -1).to_list(500)
    stats = {s["flipbook_id"]: s.get("views", 0) async for s in db.stats.find({"flipbook_id": {"$in": [f["id"] for f in items]}}, {"_id": 0, "flipbook_id": 1, "views": 1})}
    return [{**public_view(f, brand), "views": stats.get(f["id"], 0)} for f in items]


@api.post("/flipbooks/{fid}/track")
async def track(fid: str, body: TrackEvent, authorization: Optional[str] = Header(None)):
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0, "owner_hash": 1, "page_count": 1})
    if not fb:
        raise HTTPException(status_code=404, detail="Flipbook not found")
    if optional_owner(authorization) == fb["owner_hash"]:
        await note_team_device(fb["owner_hash"], body.visitor)
        return {"ok": True, "skipped": "owner"}
    pages = [p for p in body.pages if 0 <= p < fb.get("page_count", 0)]
    inc = {f"pages.{p}": 1 for p in pages}
    if body.seconds:
        inc["seconds"] = round(body.seconds, 1)
    if body.open:
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        inc.update({"views": 1, f"days.{day}": 1, f"sources.{body.source}": 1})
        region = region_of(body.tz)
        if region:
            inc[f"regions.{region}"] = 1
        inc[f"channels.{body.channel if body.channel in CHANNELS else 'direct'}"] = 1
        if body.device:
            inc[f"devices.{body.device}"] = 1
        rd0 = read_reader(body.reader)
        try:
            first = {"at": now_iso()}
            if body.device:
                first["device"] = body.device
            if rd0:
                first["sid"] = rd0["sid"]
            res = await db.visitors.update_one({"flipbook_id": fid, "visitor": body.visitor}, {"$setOnInsert": first}, upsert=True)
            if res.upserted_id:
                inc["unique"] = 1
                # who this new reader of the issue is: counted once per person per issue
                kind = "anonymous"
                if rd0:
                    sub = await db.subscribers.find_one({"id": rd0["sid"]}, {"_id": 0, "password_hash": 1})
                    kind = "registered" if sub and sub.get("password_hash") else "named"
                inc[f"kinds.{kind}"] = 1
                seen = await db.visitors.find_one({"visitor": body.visitor, "flipbook_id": {"$ne": fid}}, {"_id": 1})
                inc["returning" if seen else "first_time"] = 1
        except DuplicateKeyError:
            pass
    if pages or body.seconds:
        upd = {"$set": {"last": now_iso()}}
        if pages:
            upd["$addToSet"] = {"pages": {"$each": pages}}
        if body.seconds:
            upd["$inc"] = {"seconds": round(body.seconds, 1)}
        await db.visitors.update_one({"flipbook_id": fid, "visitor": body.visitor}, upd)
    if inc:
        await db.stats.update_one({"flipbook_id": fid}, {"$inc": inc}, upsert=True)
    rd = read_reader(body.reader)
    if rd and (body.open or body.seconds):
        upd = {"$set": {"last": now_iso(), "library_id": rd["lib"]}, "$setOnInsert": {"first": now_iso()}}
        incs = {}
        if body.open:
            incs["opens"] = 1
        if body.seconds:
            incs["seconds"] = round(body.seconds, 1)
        if pages:
            upd["$addToSet"] = {"pages": {"$each": pages}}
        upd["$inc"] = incs
        await db.readlog.update_one({"sid": rd["sid"], "flipbook_id": fid}, upd, upsert=True)
    return {"ok": True}


# Where a reader came from: the share button they followed, or the page that linked here.
CHANNELS = {"linkedin", "whatsapp", "email", "copy", "share", "website", "search", "x", "facebook", "direct", "other"}


# Readers' country from the browser time zone: no IP lookup, nothing personal stored.
TZ_COUNTRY = {
    "Asia/Kolkata": "India", "Asia/Calcutta": "India", "Asia/Dubai": "UAE", "Asia/Singapore": "Singapore",
    "Asia/Muscat": "Oman", "Asia/Qatar": "Qatar", "Asia/Riyadh": "Saudi Arabia", "Asia/Bahrain": "Bahrain",
    "Asia/Kuwait": "Kuwait", "Asia/Kathmandu": "Nepal", "Asia/Colombo": "Sri Lanka", "Asia/Dhaka": "Bangladesh",
    "Asia/Hong_Kong": "Hong Kong", "Asia/Tokyo": "Japan", "Asia/Shanghai": "China", "Asia/Kuala_Lumpur": "Malaysia",
    "Asia/Jakarta": "Indonesia", "Asia/Bangkok": "Thailand", "Asia/Seoul": "South Korea", "Asia/Manila": "Philippines",
    "Europe/London": "United Kingdom", "Europe/Dublin": "Ireland", "Europe/Paris": "France", "Europe/Berlin": "Germany",
    "Europe/Amsterdam": "Netherlands", "Europe/Zurich": "Switzerland", "Europe/Luxembourg": "Luxembourg",
    "Europe/Madrid": "Spain", "Europe/Rome": "Italy", "Europe/Stockholm": "Sweden", "Africa/Johannesburg": "South Africa",
    "Africa/Nairobi": "Kenya", "Africa/Lagos": "Nigeria", "Indian/Mauritius": "Mauritius", "America/Toronto": "Canada",
    "America/Vancouver": "Canada", "Pacific/Auckland": "New Zealand",
}


def region_of(tz: str) -> str:
    tz = (tz or "").strip()
    if not re.fullmatch(r"[A-Za-z_]+(/[A-Za-z_+-]+){0,2}", tz):
        return ""
    if tz in TZ_COUNTRY:
        return TZ_COUNTRY[tz]
    area = tz.split("/")[0]
    if area == "America" and tz.split("/")[-1] in {"New_York", "Chicago", "Denver", "Los_Angeles", "Phoenix", "Detroit", "Anchorage"}:
        return "United States"
    if area == "Australia":
        return "Australia"
    return {"Europe": "Europe (other)", "Asia": "Asia (other)", "Africa": "Africa", "America": "Americas", "Pacific": "Pacific"}.get(area, "Other")


@api.get("/flipbooks/{fid}/stats")
async def get_stats(fid: str, ohash: str = Depends(require_owner)):
    fb = await owned_flipbook(fid, ohash)
    s = await db.stats.find_one({"flipbook_id": fid}, {"_id": 0}) or {}
    today = datetime.now(timezone.utc).date()
    days = s.get("days", {})
    last30 = [{"date": d, "views": days.get(d, 0)} for d in ((today - timedelta(days=i)).isoformat() for i in range(29, -1, -1))]
    pages = s.get("pages", {})
    return {
        "views": s.get("views", 0), "unique": s.get("unique", 0),
        "sources": {"link": s.get("sources", {}).get("link", 0), "embed": s.get("sources", {}).get("embed", 0)},
        "days": last30, "pages": [pages.get(str(i), 0) for i in range(fb.get("page_count", 0))],
    }


@api.get("/flipbooks/{fid}")
async def get_flipbook(fid: str, authorization: Optional[str] = Header(None), x_reader: Optional[str] = Header(None)):
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0})
    if not fb:
        raise HTTPException(status_code=404, detail="Flipbook not found")
    if optional_owner(authorization) != fb["owner_hash"] and await gate_for(fid, x_reader, authorization):
        raise HTTPException(status_code=401, detail="archive_gate")
    view = public_view(fb, await get_brand(fb["owner_hash"]))
    view["is_owner"] = optional_owner(authorization) == fb["owner_hash"]
    return view


@api.put("/flipbooks/{fid}")
async def update_flipbook(fid: str, body: FlipbookUpdate, ohash: str = Depends(require_owner)):
    fb = await owned_flipbook(fid, ohash)
    changes = {k: v for k, v in body.model_dump(exclude_none=True).items()}
    if body.overlays is not None:
        changes["overlays"] = [o.model_dump() for o in body.overlays if o.page < max(fb.get("page_count", 0), 1)]
    changes["updated_at"] = now_iso()
    await db.flipbooks.update_one({"id": fid}, {"$set": changes})
    fb.update(changes)
    view = public_view(fb, await get_brand(ohash))
    view["is_owner"] = True
    return view


@api.delete("/flipbooks/{fid}")
async def delete_flipbook(fid: str, ohash: str = Depends(require_manager)):
    await owned_flipbook(fid, ohash)
    await db.flipbooks.update_one({"id": fid}, {"$set": {"is_deleted": True}})
    await db.files.update_many({"storage_path": {"$regex": f"^{APP_NAME}/pages/{fid}/"}}, {"$set": {"is_deleted": True}})
    return {"ok": True}


@api.post("/media")
async def upload_media(file: UploadFile = File(...), ohash: str = Depends(require_owner)):
    ctype = (file.content_type or "").lower()
    if ctype in IMAGE_TYPES:
        kind, ext, limit = "image", IMAGE_TYPES[ctype], MAX_IMAGE
    elif ctype in VIDEO_TYPES:
        kind, ext, limit = "video", VIDEO_TYPES[ctype], MAX_VIDEO
    else:
        raise HTTPException(status_code=400, detail="Only images (JPG, PNG, WEBP, GIF, SVG) or videos (MP4, WEBM, MOV) are allowed")
    data = await file.read()
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"File too large (max {limit // (1024 * 1024)} MB)")
    if not sniff_ok(data, ext):
        raise HTTPException(status_code=400, detail="The file content doesn't match its type")
    path = await store_file(data, ctype, ext, f"media/{kind}", ohash, file.filename or "")
    return {"path": path, "kind": kind}


# ---------------------------------------------------------------- libraries
# A library is a public, branded shelf of a workspace's flipbooks (e.g. a
# monthly newsletter archive) with search across every page.

MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                      "september", "october", "november", "december"], 1)}
MONTH_ABBR = {m[:3]: i for m, i in MONTHS.items()}
MONTH_NAMES = {i: m.capitalize() for m, i in MONTHS.items()}


SHELVES = [("monthly", "Monthly Communique"), ("special", "Special Communiques"), ("articles", "Articles"), ("presentations", "Presentations & Budget")]


def shelf_of(it: dict) -> str:
    return it.get("shelf") or ("special" if it.get("special") else "monthly")


def guess_shelf(name: str) -> str:
    if re.search(r"article|journal|column|op-?ed", name, re.I):
        return "articles"
    if re.search(r"budget|presentation|\bppt|deck|webinar|seminar|slides", name, re.I):
        return "presentations"
    return ""


def guess_issue(name: str) -> dict:
    info = _guess_issue(name)
    shelf = guess_shelf(name)
    if shelf:
        info.update(shelf=shelf, special=True, kind=info.get("kind") if info.get("kind") not in ("", "Special edition") else ("Article" if shelf == "articles" else "Budget" if re.search("budget", name, re.I) else "Presentation"))
    return info


def _guess_issue(name: str) -> dict:
    """'Monthly Communique_October 2026' -> label October 2026, date 2026-10.
    Anything that isn't a plain monthly issue is marked as a special edition."""
    base = re.sub(r"\.pdf$", "", name, flags=re.I)
    m = re.search(r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s_\-.,]*((?:19|20)\d{2})", base, re.I)
    if not m:
        return {"label": clean_title(base), "date": "", "special": True, "kind": "Special edition"}
    month, year = MONTH_ABBR[m.group(1).lower()], int(m.group(2))
    when = f"{MONTH_NAMES[month]} {year}"
    special = not re.search(r"monthly", base, re.I)
    kind = ""
    if special:
        words = [w for w in re.sub(r"[_\-]+", " ", base[:m.start()]).split() if w.lower() not in ("sdu", "communique", "the")]
        words = [w if w.isupper() else w.lower() for w in words]
        kind = (" ".join(words) + " edition").strip()
        kind = kind[0].upper() + kind[1:] if words else "Special edition"
    return {"label": when, "date": f"{year:04d}-{month:02d}", "special": special, "kind": kind}


def clean_title(t: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[_]+", " ", t)).strip()[:150]


class Deadline(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    title: str = Field(min_length=1, max_length=200)
    page: Optional[int] = Field(None, ge=0, le=5000)


class LibraryItem(BaseModel):
    flipbook_id: str = Field(max_length=40)
    label: str = Field("", max_length=120)
    date: str = Field("", pattern=r"^(\d{4}-\d{2})?$")
    special: bool = False
    kind: str = Field("", max_length=60)
    shelf: Literal["", "monthly", "special", "articles", "presentations"] = ""
    deadlines: List[Deadline] = Field(default_factory=list, max_length=30)


class LibraryIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    subtitle: str = Field("", max_length=300)


class LibraryUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=120)
    subtitle: Optional[str] = Field(None, max_length=300)
    items: Optional[List[LibraryItem]] = Field(None, max_length=500)
    pitch_title: Optional[str] = Field(None, max_length=80)
    pitch_text: Optional[str] = Field(None, max_length=400)
    offer_credentials: Optional[bool] = None
    archive_gate: Optional[bool] = None
    email_tag: Optional[str] = Field(None, max_length=60)


class AddItem(BaseModel):
    flipbook_id: str = Field(max_length=40)
    filename: str = Field("", max_length=300)
    shelf: Literal["", "monthly", "special", "articles", "presentations"] = ""


async def workspace_plan(ohash: str) -> dict:
    ws = await db.workspaces.find_one({"id": ohash.split(":", 1)[1]}, {"_id": 0, "plan": 1}) if ohash.startswith("ws:") else None
    return PLANS.get((ws or {}).get("plan", "free"), PLANS["free"])


async def owned_library(lid: str, ohash: str) -> dict:
    lib = await db.libraries.find_one({"id": lid, "is_deleted": False}, {"_id": 0})
    if not lib or lib["owner_hash"] != ohash:
        raise HTTPException(status_code=404, detail="Library not found")
    return lib


def sort_items(items: list) -> list:
    return sorted(items, key=lambda i: (i.get("date") or "0000-00", not i.get("special")), reverse=True)


async def library_view(lib: dict, public: bool) -> dict:
    ids = [i["flipbook_id"] for i in lib.get("items", [])]
    books = {b["id"]: b async for b in db.flipbooks.find({"id": {"$in": ids}, "is_deleted": False},
                                                          {"_id": 0, "id": 1, "title": 1, "status": 1, "error": 1, "thumbs": 1, "pages": 1, "page_count": 1, "pages_done": 1, "toc": 1, "page_width": 1, "page_height": 1, "cover_mask": 1})}
    items = []
    for it in sort_items(lib.get("items", [])):
        b = books.get(it["flipbook_id"])
        if not b or (public and b["status"] != "ready"):
            continue
        items.append({**it, "status": b["status"], "page_count": b.get("page_count", 0), "pages_done": b.get("pages_done", 0), "error": b.get("error") if b["status"] == "failed" else None,
                      "cover": (b.get("pages") or [""])[0], "thumb": (b.get("thumbs") or [""])[0],
                      "aspect": (b.get("page_width") or 595) / max(b.get("page_height") or 842, 1),
                      "toc": b.get("toc", []) if public else [], "title": b["title"], "cover_mask": b.get("cover_mask"), "shelf": shelf_of(it)})
    audio = {a["flipbook_id"]: a async for a in db.audio.find({"library_id": lib["id"], "path": {"$nin": [None, ""]}}, {"_id": 0, "flipbook_id": 1, "path": 1, "duration": 1, "chapters": 1, "kind": 1, "live_kind": 1})}
    for i in items:
        a = audio.get(i["flipbook_id"])
        if a:
            i["audio"] = {"path": a["path"], "duration": a.get("duration", 0), "chapters": a.get("chapters", []), "kind": live_audio_kind(a)}
    plan = await workspace_plan(lib["owner_hash"])
    brand = await get_brand(lib["owner_hash"])
    return {"id": lib["id"], "slug": lib["slug"], "title": lib["title"], "subtitle": lib.get("subtitle", ""),
            "items": items, "brand": Brand(**brand).model_dump() if brand else Brand().model_dump(),
            "show_badge": not plan["remove_badge"], "updated_at": lib.get("updated_at", lib["created_at"]),
            "pitch_title": lib.get("pitch_title", ""), "pitch_text": lib.get("pitch_text", ""),
            "offer_credentials": bool(lib.get("offer_credentials")),
            "invite_only": bool(lib.get("invite_only")),
            "archive_gate": gate_on(lib), "public_fid": next((i["flipbook_id"] for i in items if i["shelf"] == "monthly" and i["status"] == "ready"), None),
            "ask_ai": bool(plan.get("ai_search") and ask_mod.key()),
            "industries": personal.INDUSTRIES,
            "desk_email": mail_ready(),
            **({} if public else {"email_tag": lib.get("email_tag", "")}),
            "shelves": [{"id": k, "name": n, "count": sum(1 for i in items if i["shelf"] == k)} for k, n in SHELVES]}


@api.get("/libraries")
async def list_libraries(ohash: str = Depends(require_owner)):
    libs = await db.libraries.find({"owner_hash": ohash, "is_deleted": False}, {"_id": 0}).sort("created_at", -1).to_list(100)
    return [await library_view(l, public=False) for l in libs]


@api.post("/libraries")
async def create_library(body: LibraryIn, ohash: str = Depends(require_owner)):
    plan = await workspace_plan(ohash)
    count = await db.libraries.count_documents({"owner_hash": ohash, "is_deleted": False})
    if plan["libraries"] is not None and count >= plan["libraries"]:
        raise HTTPException(status_code=403, detail="Libraries are available on the Premium and Pro Plus plans")
    base = slugify(body.title)
    slug, n = base, 1
    while await db.libraries.find_one({"slug": slug}, {"_id": 1}):
        n += 1
        slug = f"{base}-{n}"
    lib = {"id": uuid.uuid4().hex[:12], "slug": slug, "owner_hash": ohash, "title": body.title.strip(),
           "subtitle": body.subtitle.strip(), "items": [], "is_deleted": False, "created_at": now_iso()}
    await db.libraries.insert_one(dict(lib))
    return await library_view(lib, public=False)


@api.get("/libraries/{lid}")
async def get_library(lid: str, ohash: str = Depends(require_owner)):
    return await library_view(await owned_library(lid, ohash), public=False)


@api.put("/libraries/{lid}")
async def update_library(lid: str, body: LibraryUpdate, ohash: str = Depends(require_owner), authorization: Optional[str] = Header(None)):
    lib = await owned_library(lid, ohash)
    if is_preparer((await member_of(authorization))[1]):
        if body.model_dump(exclude_none=True).keys() - {"items"}:
            raise HTTPException(status_code=403, detail="Your access is for the issues. Ask the owner to change the settings.")
        gone = {i["flipbook_id"] for i in lib.get("items", [])} - {i.flipbook_id for i in body.items or []}
        # an upload that never finished can be cleared away; an issue can't
        if gone and await db.flipbooks.count_documents({"id": {"$in": list(gone)}, "status": "failed"}) < len(gone):
            raise HTTPException(status_code=403, detail="Only the owner can take an issue away. If someone added one just now, refresh the page and try again.")
    changes = {}
    if body.title is not None:
        changes["title"] = body.title.strip()
    if body.subtitle is not None:
        changes["subtitle"] = body.subtitle.strip()
    for k in ("pitch_title", "pitch_text"):
        v = getattr(body, k)
        if v is not None:
            changes[k] = v.strip()
    if body.offer_credentials is not None:
        changes["offer_credentials"] = body.offer_credentials
    if body.archive_gate is not None:
        changes["archive_gate"] = body.archive_gate
    if body.email_tag is not None:
        changes["email_tag"] = body.email_tag.strip()
    if body.items is not None:
        mine = {b["id"] async for b in db.flipbooks.find({"id": {"$in": [i.flipbook_id for i in body.items]}, "owner_hash": ohash}, {"_id": 0, "id": 1})}
        changes["items"] = [i.model_dump() for i in body.items if i.flipbook_id in mine]
    changes["updated_at"] = now_iso()
    library_cache.clear()
    door_cache.clear()

    await db.libraries.update_one({"id": lid}, {"$set": changes})
    lib.update(changes)
    search_cache.pop(lib["slug"], None)
    return await library_view(lib, public=False)


@api.post("/libraries/{lid}/items")
async def add_library_item(lid: str, body: AddItem, ohash: str = Depends(require_owner)):
    lib = await owned_library(lid, ohash)
    await owned_flipbook(body.flipbook_id, ohash)
    items = [i for i in lib.get("items", []) if i["flipbook_id"] != body.flipbook_id]
    info = guess_issue(body.filename or body.flipbook_id)
    if body.shelf:
        info["shelf"] = body.shelf
        info["special"] = body.shelf != "monthly"
        if body.shelf != "monthly" and not info.get("kind"):
            info["kind"] = {"special": "Special edition", "articles": "Article", "presentations": "Presentation"}[body.shelf]
    items.append({"flipbook_id": body.flipbook_id, **info})
    library_cache.clear()

    await db.libraries.update_one({"id": lid}, {"$set": {"items": items, "updated_at": now_iso()}})
    lib["items"] = items
    search_cache.pop(lib["slug"], None)
    return await library_view(lib, public=False)


class LibraryRemove(BaseModel):
    name: str = Field(max_length=200)


async def library_issues(lib: dict) -> int:
    """Issues still on the library's shelves, those whose upload never finished included."""
    return await db.flipbooks.count_documents({"id": {"$in": [i["flipbook_id"] for i in lib.get("items", [])]}, "is_deleted": False})


@api.get("/libraries/{lid}/remove")
async def library_remove_check(lid: str, authorization: Optional[str] = Header(None)):
    """What an owner is shown before deleting a library."""
    lib, _, _ = await invite_admin(lid, authorization, owner=True)
    return {"title": lib["title"], "issues": await library_issues(lib), "readers": await db.subscribers.count_documents({"library_id": lid}),
            "comments": await db.comments.count_documents({"library_id": lid}), "questions": await db.asks.count_documents({"library_id": lid}),
            "videos": await db.reels.count_documents({"lid": lid, "deleted": {"$ne": True}})}


@api.post("/libraries/{lid}/remove")
async def remove_library(lid: str, body: LibraryRemove, authorization: Optional[str] = Header(None)):
    """An owner deletes a library for good, with its readers and everything kept about them. The
    owner types its name, and a library that still holds issues is refused whoever asks: the issues
    are taken out first, which no slip of the hand does to a full library."""
    lib, uid, _ = await invite_admin(lid, authorization, owner=True)
    n = await library_issues(lib)
    if n:
        raise HTTPException(status_code=409, detail=f"This library still holds {n} {'issue' if n == 1 else 'issues'}. Take them out before deleting it.")
    if " ".join(body.name.split()) != " ".join(lib["title"].split()):
        raise HTTPException(status_code=400, detail="That isn't the name of this library.")
    # closed first, so nothing new arrives; only if no issue was added in the meantime
    shut = await db.libraries.update_one({"id": lid, "is_deleted": False, "items": lib.get("items")}, {"$set": {"is_deleted": True, "removing": True}})
    if not shut.modified_count:
        raise HTTPException(status_code=409, detail="This library was changed just now. Reload the page and check it again.")
    logger.info("Library %s deleted by %s", lid, uid)
    await erase_library(lib)
    return {"ok": True}


# Everything kept per library, under its library_id. Issues belong to the workspace, not to a library.
LIBRARY_COLLECTIONS = ("subscribers", "desk", "comments", "readlog", "asks", "asks_removed", "pulse", "lens", "lens_personal", "material", "prepared", "prime_cycles", "prime_input",
                       "team_notes", "briefs", "audio", "campaigns", "milestones", "notices", "invites", "invite_requests", "push_subs")


async def erase_library(lib: dict) -> None:
    """Clears a closed library: stored files, then records, and the library itself last, so that
    a restart half way can carry on from the start (see startup)."""
    lid, slug = lib["id"], lib["slug"]
    paths = {f.get("path") for c in (db.material, db.prime_input) for m in await c.find({"library_id": lid}, {"_id": 0, "files": 1}).to_list(None) for f in m.get("files", [])}
    paths |= {a.get("path") async for a in db.audio.find({"library_id": lid}, {"_id": 0, "path": 1})}
    async for r in db.reels.find({"lid": lid}, {"_id": 0, "video": 1, "poster": 1}):
        for p in (r.get("video"), r.get("poster")):
            if p and not await db.reels.find_one({"lid": {"$ne": lid}, "$or": [{"video": p}, {"poster": p}]}, {"_id": 1}):
                paths.add(p)
    await drop_stored([p for p in paths if p])
    sids = [s["id"] async for s in db.subscribers.find({"library_id": lid}, {"_id": 0, "id": 1})]
    await db.readlog.delete_many({"sid": {"$in": sids}})  # older reading history doesn't name the library
    for name in LIBRARY_COLLECTIONS:
        await db[name].delete_many({"library_id": lid})
    await db.reels.delete_many({"lid": lid})
    await db.shortlinks.delete_many({"target.slug": slug})
    await db.libraries.delete_one({"id": lid, "is_deleted": True})
    for cache in (library_cache, search_cache, door_cache, reels_cache, signals_cache):
        cache.clear()


async def finish_removals() -> None:
    """A library whose deletion a restart cut short."""
    async for lib in db.libraries.find({"removing": True, "is_deleted": True}, {"_id": 0}):
        await erase_library(lib)


@api.get("/libraries/{lid}/stats")
async def library_stats(lid: str, ohash: str = Depends(require_owner)):
    lib = await owned_library(lid, ohash)
    meta = {i["flipbook_id"]: i for i in lib.get("items", [])}
    ids = list(meta)
    stats = {s["flipbook_id"]: s async for s in db.stats.find({"flipbook_id": {"$in": ids}}, {"_id": 0})}
    readers: Dict[str, list] = {}
    async for v in db.visitors.find({"flipbook_id": {"$in": ids}}, {"_id": 0, "flipbook_id": 1, "visitor": 1, "pages": 1, "seconds": 1}):
        readers.setdefault(v["flipbook_id"], []).append(v)
    today = datetime.now(timezone.utc).date()
    span = [(today - timedelta(days=i)).isoformat() for i in range(29, -1, -1)]
    days = {d: 0 for d in span}
    regions: Dict[str, int] = {}
    channels: Dict[str, int] = {}
    rows, people = [], set()
    for fid in ids:
        s, rs = stats.get(fid, {}), readers.get(fid, [])
        for d in span:
            days[d] += s.get("days", {}).get(d, 0)
        for k, n in s.get("regions", {}).items():
            regions[k] = regions.get(k, 0) + n
        for k, n in s.get("channels", {}).items():
            channels[k] = channels.get(k, 0) + n
        people.update(r["visitor"] for r in rs)
        pages = s.get("pages", {})
        top = sorted(((int(k), n) for k, n in pages.items()), key=lambda x: -x[1])[:3]
        it = meta[fid]
        rows.append({"flipbook_id": fid, "label": f"{it.get('kind')}, {it.get('label')}" if it.get("special") else it.get("label", ""),
                     "date": it.get("date", ""), "views": s.get("views", 0), "readers": len(rs),
                     "avg_pages": round(sum(len(r.get("pages", [])) for r in rs) / len(rs), 1) if rs else 0,
                     "avg_seconds": round(sum(r.get("seconds", 0) for r in rs) / len(rs)) if rs else 0,
                     "top_pages": [{"page": p, "views": n} for p, n in top]})
    useful: Dict[str, int] = {}
    async for r in db.reactions.find({"flipbook_id": {"$in": ids}}, {"_id": 0, "flipbook_id": 1}):
        useful[r["flipbook_id"]] = useful.get(r["flipbook_id"], 0) + 1
    for r in rows:
        r["useful"] = useful.get(r["flipbook_id"], 0)
    rows.sort(key=lambda r: r["date"], reverse=True)
    all_readers = [r for rs in readers.values() for r in rs]
    return {
        "views": sum(r["views"] for r in rows), "readers": len(people),
        "pages_read": sum(len(r.get("pages", [])) for r in all_readers),
        "avg_seconds": round(sum(r.get("seconds", 0) for r in all_readers) / len(all_readers)) if all_readers else 0,
        "days": [{"date": d, "views": days[d]} for d in span],
        "regions": sorted(({"name": k, "views": n} for k, n in regions.items()), key=lambda r: -r["views"]),
        "channels": sorted(({"name": k, "views": n} for k, n in channels.items()), key=lambda r: -r["views"]),
        "items": rows,
        "subscribers": await db.subscribers.count_documents({"library_id": lid}),
        "useful": sum(useful.values()),
    }


# ---------------------------------------------------------------- insights
# One page that answers what the firm wants to know: is each issue landing, who reads,
# what they care about, and who to talk to next. Built from what the site already records.
def section_at(toc: list, page: int) -> tuple:
    """The (section, title) a page belongs to: the last contents entry at or before it.
    Entries the contents reader couldn't place have page None and are passed over."""
    best = ("", "")
    for sec in toc or []:
        for it in sec.get("items", []):
            at = it.get("page")
            if at is not None and int(at) <= page:
                best = (sec.get("section", ""), it.get("title", ""))
    return best


@api.get("/libraries/{lid}/insights")
async def library_insights(lid: str, ohash: str = Depends(require_manager), authorization: Optional[str] = Header(None)):
    lib = await owned_library(lid, ohash)
    prime_ok = await prime_of(authorization)
    items = [i for i in sort_items(lib.get("items", []))]
    meta = {i["flipbook_id"]: i for i in items}
    ids = list(meta)
    books = {b["id"]: b async for b in db.flipbooks.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "toc": 1, "page_count": 1})}
    stats = {x["flipbook_id"]: x async for x in db.stats.find({"flipbook_id": {"$in": ids}}, {"_id": 0})}
    vis: Dict[str, list] = {}
    async for v in db.visitors.find({"flipbook_id": {"$in": ids}}, {"_id": 0, "flipbook_id": 1, "visitor": 1, "pages": 1, "seconds": 1}):
        vis.setdefault(v["flipbook_id"], []).append(v)
    useful: Dict[str, int] = {}
    async for r in db.reactions.find({"flipbook_id": {"$in": ids}}, {"_id": 0, "flipbook_id": 1}):
        useful[r["flipbook_id"]] = useful.get(r["flipbook_id"], 0) + 1
    now = datetime.now(timezone.utc)
    ago = lambda d: (now - timedelta(days=d)).isoformat()

    # each issue: who opened it, how far they got, how long they stayed
    issues, sections, pages_by = [], {}, []
    for fid in ids:
        it, st, vs, b = meta[fid], stats.get(fid, {}), vis.get(fid, []), books.get(fid, {})
        pc = max(1, int(b.get("page_count") or 1))
        through = [min(1.0, len(v.get("pages", [])) / pc) for v in vs]
        for p, n in (st.get("pages") or {}).items():
            sec, title = section_at(b.get("toc", []), int(p))
            if sec:
                sections[sec] = sections.get(sec, 0) + n
            pages_by.append({"flipbook_id": fid, "issue": issue_name(it), "page": int(p), "views": n, "section": sec, "title": title})
        issues.append({"flipbook_id": fid, "label": issue_name(it), "date": it.get("date", ""), "shelf": shelf_of(it),
                       "readers": len(vs), "opens": st.get("views", 0), "pages": pc,
                       "readthrough": round(100 * sum(through) / len(through)) if through else 0,
                       "finished": sum(1 for t in through if t >= 0.8),
                       "avg_seconds": round(sum(v.get("seconds", 0) for v in vs) / len(vs)) if vs else 0,
                       "useful": useful.get(fid, 0),
                       # who came: counted once per person per issue, from the day this was added
                       "devices": st.get("devices", {}), "kinds": st.get("kinds", {}),
                       "returning": st.get("returning", 0), "first_time": st.get("first_time", 0)})
    monthly = sorted([i for i in issues if i["shelf"] == "monthly"], key=lambda i: i["date"], reverse=True)
    latest, prev = (monthly + [None, None])[:2]

    # opens per day, 90 days
    span = [(now.date() - timedelta(days=i)).isoformat() for i in range(89, -1, -1)]
    days = {d: 0 for d in span}
    regions, channels = {}, {}
    for st in stats.values():
        for d, n in (st.get("days") or {}).items():
            if d in days:
                days[d] += n
        for k, n in (st.get("regions") or {}).items():
            regions[k] = regions.get(k, 0) + n
        for k, n in (st.get("channels") or {}).items():
            channels[k] = channels.get(k, 0) + n

    # the people the firm knows
    subs = await db.subscribers.find({"library_id": lid}, {"_id": 0, "id": 1, "name": 1, "organisation": 1, "email": 1, "industry": 1, "industries": 1,
                                                          "describes": 1, "password_hash": 1, "personal": 1, "source": 1, "wants_credentials": 1,
                                                          "status": 1, "created_at": 1, "interests": 1}).to_list(5000)
    reads: Dict[str, dict] = {}
    issue_sids: Dict[str, set] = {}
    async for r in db.readlog.find({"library_id": lid}, {"_id": 0, "sid": 1, "flipbook_id": 1, "opens": 1, "pages": 1, "last": 1}):
        issue_sids.setdefault(r.get("flipbook_id", ""), set()).add(r["sid"])
        x = reads.setdefault(r["sid"], {"opens": 0, "pages": 0, "issues": 0, "last": ""})
        x["opens"] += r.get("opens", 0); x["pages"] += len(r.get("pages", [])); x["issues"] += 1
        x["last"] = max(x["last"], r.get("last") or "")
    asked: Dict[str, int] = {}
    q_all = q30 = q_prev = 0
    uncovered: Dict[str, dict] = {}
    async for a in db.asks.find({"library_id": lid}, {"_id": 0, "sid": 1, "question": 1, "covered": 1, "created_at": 1, "follow_up": 1}):
        if a.get("sid"):
            asked[a["sid"]] = asked.get(a["sid"], 0) + 1
        q_all += 1
        at = a.get("created_at", "")
        if at >= ago(30):
            q30 += 1
        elif at >= ago(60):
            q_prev += 1
        if a.get("covered") is False and not a.get("follow_up"):
            k = ask_key(a["question"])
            u = uncovered.setdefault(k, {"question": a["question"], "times": 0, "last": ""})
            u["times"] += 1; u["last"] = max(u["last"], at)
    registered = [x for x in subs if x.get("password_hash")]
    inds: Dict[str, int] = {}
    for x in subs:
        for i in personal.industries_of(x):
            inds[i] = inds.get(i, 0) + 1
    describes = {"one": 0, "group": 0, "adviser": 0}
    for x in registered:
        describes[describes_of(x)] = describes.get(describes_of(x), 0) + 1
    followed: Dict[str, int] = {}
    for x in subs:
        for t in x.get("interests") or []:
            followed[t] = followed.get(t, 0) + 1

    # who to talk to: known readers who keep coming back or asked, and nobody has contacted yet.
    # Never the firm's own people, who still count everywhere else and stay in the readers list
    def heat(x):
        r = reads.get(x["id"], {})
        return r.get("opens", 0) + 2 * r.get("issues", 0) + 3 * asked.get(x["id"], 0) + (5 if x.get("source") == "ask" or x.get("wants_credentials") else 0)
    warm = sorted((x for x in subs if x.get("status", "new") == "new" and heat(x) > 0 and not is_ours(x.get("email", ""))), key=heat, reverse=True)[:6]
    people = len({v["visitor"] for vs in vis.values() for v in vs})
    deep = len({v["visitor"] for vs in vis.values() for v in vs if len(v.get("pages", [])) >= 3})
    # each issue's known readers by industry, from the readers the firm knows by name
    by_id = {x["id"]: x for x in subs}
    for i in issues:
        ind: Dict[str, int] = {}
        for sid in issue_sids.get(i["flipbook_id"], ()):
            for name in personal.industries_of(by_id.get(sid, {})) or ["Not given"]:
                ind[name] = ind.get(name, 0) + 1
        i["known"] = len(issue_sids.get(i["flipbook_id"], ()))
        i["industries"] = sorted(({"name": k, "n": n} for k, n in ind.items()), key=lambda r: -r["n"])[:8]
    facts = milestones.facts(vis, len(registered), q_all, monthly)
    done = await db.milestones.find({"library_id": lid}, {"_id": 0, "title": 1, "at": 1}).sort("at", -1).to_list(3)
    return {
        "latest": latest, "prev": prev, "people": people,
        "milestones": {"recent": done, "next": milestones.coming(facts)},
        "kpis": {
            "readers_latest": latest["readers"] if latest else 0, "readers_prev": prev["readers"] if prev else None,
            "readthrough_latest": latest["readthrough"] if latest else 0, "readthrough_prev": prev["readthrough"] if prev else None,
            "registered": len(registered), "registered_new": sum(1 for x in registered if (x.get("created_at") or "") >= ago(30)),
            "questions_30": q30, "questions_prev": q_prev,
            **({"personal": sum(1 for x in subs if x.get("personal"))} if prime_ok else {}),
        },
        "issues": sorted(issues, key=lambda i: i["date"]),
        "days": [{"date": d, "opens": days[d]} for d in span],
        "funnel": [
            {"step": "Opened an issue", "n": people},
            {"step": "Read 3 or more pages", "n": deep},
            {"step": "Gave their name", "n": len(subs)},
            {"step": "Registered", "n": len(registered)},
            {"step": "Asked a question", "n": sum(1 for x in subs if asked.get(x["id"]))},
            {"step": "Asked to talk to the firm", "n": sum(1 for x in subs if x.get("source") == "ask" or x.get("wants_credentials"))},
        ],
        "industries": sorted(({"name": k, "n": n} for k, n in inds.items()), key=lambda r: -r["n"])[:10],
        "describes": describes,
        "regions": sorted(({"name": k, "n": n} for k, n in regions.items()), key=lambda r: -r["n"])[:8],
        "channels": sorted(({"name": k, "n": n} for k, n in channels.items()), key=lambda r: -r["n"]),
        "sections": sorted(({"name": k, "n": n} for k, n in sections.items()), key=lambda r: -r["n"])[:8],
        "followed": sorted(({"name": k, "n": n} for k, n in followed.items()), key=lambda r: -r["n"])[:8],
        "top_pages": sorted(pages_by, key=lambda r: -r["views"])[:8],
        "unanswered": sorted(uncovered.values(), key=lambda u: (-u["times"], u["last"]))[:8],
        "warm": [{"id": x["id"], "name": x.get("name", ""), "organisation": x.get("organisation", ""), "email": x.get("email", ""),
                  "industries": personal.industries_of(x), "issues": reads.get(x["id"], {}).get("issues", 0),
                  "opens": reads.get(x["id"], {}).get("opens", 0), "asked": asked.get(x["id"], 0),
                  "wants_talk": x.get("source") == "ask" or bool(x.get("wants_credentials")),
                  "last": reads.get(x["id"], {}).get("last", "") or x.get("created_at", "")} for x in warm],
    }


@api.get("/public/contact")
async def public_contact():
    """The firm's contact address for the privacy page, from the first brand that has one."""
    b = await db.brands.find_one({"contact": {"$nin": ["", None]}}, {"_id": 0, "contact": 1, "name": 1})
    return {"contact": (b or {}).get("contact", ""), "name": (b or {}).get("name", "")}


# ---------------------------------------------------------------- shareable insight card
# The text for a card a reader shares as an image: written once per update in a neutral voice
# and kept, so every share of the same update reads the same.
@api.get("/public/libraries/{slug}/share")
async def share_card(slug: str, request: Request, flipbook_id: str = Query(max_length=40), page: int = Query(0, ge=0, le=5000),
                     title: str = Query("", max_length=300), section: str = Query("", max_length=120)):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "items": 1, "owner_hash": 1, "title": 1})
    if not lib or not any(i.get("flipbook_id") == flipbook_id for i in lib.get("items", [])):
        raise HTTPException(status_code=404, detail="Not found")
    return await share_text(lib, flipbook_id, page, title, section, client_ip(request))


async def share_text(lib: dict, flipbook_id: str, page: int, title: str, section: str, ip: str) -> dict:
    it = next(i for i in lib["items"] if i.get("flipbook_id") == flipbook_id)
    brand = await get_brand(lib["owner_hash"]) or {}
    base = {"issue": issue_name(it), "page": page, "section": section, "firm": brand.get("name", ""), "library": lib.get("title", "")}
    key = {"flipbook_id": flipbook_id, "page": page, "title": title[:300]}
    hit = await db.share_cards.find_one(key, {"_id": 0, "headline": 1, "summary": 1})
    if hit:
        return {**base, **hit}
    if await over_limit(f"share:{ip}", 30, 3600):
        return {**base, "headline": title, "summary": ""}
    t = await db.pagetext.find_one({"flipbook_id": flipbook_id, "page": page}, {"_id": 0, "text": 1})
    out = await lens_mod.write_share(clean_page_text((t or {}).get("text", "")), title, section, brand.get("name", "") or "the firm")
    if not out:
        return {**base, "headline": title, "summary": ""}
    await db.share_cards.update_one(key, {"$set": {**out, "created_at": now_iso()}}, upsert=True)
    return {**base, "headline": out["headline"], "summary": out["summary"]}


# ---------------------------------------------------------------- reader notifications
# A bell in the reader's header: a new issue, and the firm's replies to their own comments.
# Nothing is sent anywhere; the reader sees them the next time they open the site.
@api.get("/public/libraries/{slug}/notices")
async def reader_notices(slug: str, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    seen = sub.get("notices_seen") or sub.get("created_at") or ""
    since = (datetime.now(timezone.utc) - timedelta(days=60)).isoformat()
    out = []
    full = await db.libraries.find_one({"id": lib["id"]}, {"_id": 0, "items": 1, "title": 1})
    top = sort_items((full or {}).get("items", []))[:3]
    books = {b["id"]: b async for b in db.flipbooks.find({"id": {"$in": [i["flipbook_id"] for i in top]}}, {"_id": 0, "id": 1, "created_at": 1, "toc": 1})}
    title = (full or {}).get("title") or "Communique"
    the = title if title.lower().startswith("the ") else f"the {title}"
    for it in top:
        b = books.get(it["flipbook_id"], {})
        at = it.get("added_at") or b.get("created_at", "")
        if at and at >= since:
            areas = [t.get("section", "").strip() for t in (b.get("toc") or []) if t.get("section", "").strip()][:3]
            detail = ("This edition covers " + (", ".join(areas[:-1]) + " and " + areas[-1] if len(areas) > 1 else areas[0]) + ".") if areas else ""
            out.append({"kind": "issue", "at": at, "flipbook_id": it["flipbook_id"], "page": 0,
                        "text": f"{issue_name(it)} is now available in {the}" if it.get("special") else f"The {it.get('label', '')} edition of {the} is now available",
                        "detail": detail, "who": ""})
    # replies can be private, so a token that only came from a typed or mailed address doesn't show them
    mine = [c["id"] async for c in db.comments.find({"library_id": lib["id"], "sid": sub["id"], "parent": None}, {"_id": 0, "id": 1})] if sub["_own"] else []
    if sub["_own"]:
        async for c in db.comments.find({"library_id": lib["id"], "mentions.sid": sub["id"], "sid": {"$ne": sub["id"]}, "internal": {"$ne": True}, "status": "live", "created_at": {"$gte": since}}, {"_id": 0}):
            if c["author_kind"] == "staff" and c.get("parent") in mine:
                continue  # already listed as a reply
            staff = c["author_kind"] == "staff"
            who = ", ".join(x for x in (c.get("author_name"), c.get("author_title")) if x) if staff else short_name(c.get("author_name", ""))
            out.append({"kind": "mention", "at": c["created_at"], "flipbook_id": c["flipbook_id"], "page": c.get("page", 0), "reel": c.get("reel"), "c": c.get("parent") or c["id"], "text": c["body"][:160], "who": who})
    if mine:
        async for c in db.comments.find({"parent": {"$in": mine}, "author_kind": "staff", "internal": {"$ne": True}, "status": "live", "created_at": {"$gte": since}},
                                        {"_id": 0, "flipbook_id": 1, "page": 1, "reel": 1, "parent": 1, "body": 1, "author_name": 1, "author_title": 1, "created_at": 1}):
            out.append({"kind": "reply", "at": c["created_at"], "flipbook_id": c["flipbook_id"], "page": c.get("page", 0), "reel": c.get("reel"), "c": c["parent"],
                        "text": c["body"][:160], "who": ", ".join(x for x in (c.get("author_name"), c.get("author_title")) if x)})
    out.sort(key=lambda n: n["at"], reverse=True)
    for n in out:
        n["new"] = n["at"] > seen
    return {"items": out[:20], "unread": sum(1 for n in out if n["new"])}


@api.post("/public/libraries/{slug}/notices/seen")
async def reader_notices_seen(slug: str, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    await db.subscribers.update_one({"id": sub["id"]}, {"$set": {"notices_seen": now_iso()}})
    return {"ok": True}


# ---------------------------------------------------------------- team alerts by area
# Each colleague picks the areas they look after (GST, Income tax...). Their dashboard bell
# shows readers' comments and private questions on pages in those areas that no colleague
# has answered yet, plus anything given to them or tagging them. With no areas picked, they
# see every area.
class AreasIn(BaseModel):
    areas: List[str] = Field(default_factory=list, max_length=20)


@api.get("/team/areas")
async def team_areas(authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    ohash = ws_owner(m["workspace_id"])
    names: Dict[str, int] = {}
    async for b in db.flipbooks.find({"owner_hash": ohash, "is_deleted": False}, {"_id": 0, "toc": 1}):
        for sec in b.get("toc") or []:
            n = (sec.get("section") or "").strip()
            if n:
                names[n] = names.get(n, 0) + 1
    return {"areas": [k for k, _ in sorted(names.items(), key=lambda kv: -kv[1])][:30], "mine": m.get("areas", [])}


@api.put("/team/{uid}/areas")
async def team_set_areas(uid: str, body: AreasIn, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    if uid != user["id"] and m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only the owner can set someone else's areas")
    clean = list(dict.fromkeys(a.strip()[:80] for a in body.areas if a.strip()))
    await db.members.update_one({"workspace_id": m["workspace_id"], "user_id": uid}, {"$set": {"areas": clean}})
    return {"areas": clean}


@api.get("/team/alerts")
async def team_alerts(authorization: Optional[str] = Header(None)):
    """What waits for a colleague: comments to approve, readers without an answer, and team
    comments they haven't seen. Nothing that waits drops off with age. Readers' comments that were
    dealt with stay below, marked so and never as new, for a colleague to see that it happened."""
    user, m = await caller(authorization)
    v = member_viewer(m, user["name"])
    areas = {a.lower() for a in m.get("areas", [])}
    seen = m.get("alerts_seen", "")
    out, waiting = [], {}
    async for lib in db.libraries.find({"owner_hash": ws_owner(m["workspace_id"]), "is_deleted": False}, {"_id": 0, "id": 1, "slug": 1, "items": 1}):
        for t in await comment_threads(lib, v):
            named = [x.get("uid") for x in t["last"].get("mentions", [])] if t["last"]["author_kind"] == "staff" else []
            new = t["last_at"] > seen and not t["last_mine"] and (not named or v["uid"] in named)  # tagging someone tells only them
            todo = t["state"] in ("approve", "waiting") or t["for_me"]
            if todo:
                waiting[lib["id"]] = waiting.get(lib["id"], 0) + 1
            past = not todo and t["root"]["author_kind"] == "reader"
            if not todo and not past and not new:
                continue
            if areas and t["area"] and t["area"].lower() not in areas and not t["for_me"] and t["state"] != "approve":
                continue
            r, last = t["root"], t["root"] if past else t["last"]
            out.append({"id": r["id"], "library_id": lib["id"], "slug": lib["slug"], "flipbook_id": r["flipbook_id"], "page": r.get("page", 0), "reel": r.get("reel"),
                        "area": t["area"], "topic": t["topic"], "place": t["place"], "text": last["body"][:200],
                        "who": ", ".join(x for x in (last.get("author_name"), last.get("author_company")) if x),
                        "audience": r.get("audience"), "status": last.get("status"), "state": t["state"], "for_me": t["for_me"],
                        "assigned": (t["assigned"] or {}).get("name", ""), "team": r["author_kind"] == "staff", "at": t["last_at"], "past": past, "new": new and not past})
    out.sort(key=lambda x: x["at"], reverse=True)
    out = [x for x in out if not x["past"]][:50] + [x for x in out if x["past"]][:20]
    news = await notices_for(user, m, seen)
    return {"items": out, "news": news, "unread": sum(1 for x in out + news if x["new"]), "waiting": waiting, "areas": m.get("areas", []),
            "owner": m.get("role") == "owner"}


@api.post("/team/alerts/seen")
async def team_alerts_seen(authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    await db.members.update_one({"workspace_id": m["workspace_id"], "user_id": user["id"]}, {"$set": {"alerts_seen": now_iso()}})
    return {"ok": True}


# ---------------------------------------------------------------- backup
# The free database plan keeps no backups of its own, so an owner can download everything
# the site knows as one zip of JSON files. Passwords, sign-in links and secrets stay out:
# after a restore, people choose a new password. Issue PDFs and page images live in file
# storage, which is listed in files.json but not copied.
BACKUP_SKIP = {"password_hash", "token", "token_hash", "k", "key", "secret"}
BACKUP_COLLECTIONS = ("workspaces", "members", "users", "brands", "libraries", "flipbooks", "pagetext", "subscribers", "comments",
                      "reactions", "desk", "asks", "lens", "lens_personal", "team_notes", "briefs", "audio", "stats", "visitors", "readlog", "campaigns", "files", "access_requests", "reels", "shortlinks", "material", "prepared", "prime_cycles", "prime_input", "pulse", "milestones", "notices", "invites", "invite_requests")


PRIME_COLLECTIONS = {"material", "prepared", "prime_cycles", "prime_input", "lens_personal", "team_notes"}


@api.get("/backup")
async def backup(authorization: Optional[str] = Header(None)):
    import io
    import zipfile
    user, m = await caller(authorization)
    if m.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Only an owner can download a backup")
    ohash = ws_owner(m["workspace_id"])
    libs = [x["id"] async for x in db.libraries.find({"owner_hash": ohash}, {"_id": 0, "id": 1})]
    fids = [x["id"] async for x in db.flipbooks.find({"owner_hash": ohash}, {"_id": 0, "id": 1})]
    uids = [x["user_id"] async for x in db.members.find({"workspace_id": m["workspace_id"]}, {"_id": 0, "user_id": 1})]
    scope = {"workspaces": {"id": m["workspace_id"]}, "members": {"workspace_id": m["workspace_id"]}, "users": {"id": {"$in": uids}},
             "brands": {"owner_hash": ohash}, "libraries": {"owner_hash": ohash}, "flipbooks": {"owner_hash": ohash},
             "pagetext": {"flipbook_id": {"$in": fids}}, "stats": {"flipbook_id": {"$in": fids}}, "visitors": {"flipbook_id": {"$in": fids}},
             "files": {"owner_hash": ohash}, "campaigns": {"library_id": {"$in": libs}},
             "access_requests": {"_none": True}}
    def clean(d):
        if isinstance(d, dict):
            return {k: clean(v) for k, v in d.items() if k != "_id" and k not in BACKUP_SKIP}
        if isinstance(d, list):
            return [clean(v) for v in d]
        return d if isinstance(d, (str, int, float, bool, type(None))) else str(d)
    buf = io.BytesIO()
    counts = {}
    prime_ok = await sees_prime(m)  # an owner who doesn't see Prime gets no Prime material and no Prime marks
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in BACKUP_COLLECTIONS:
            if not prime_ok and name in PRIME_COLLECTIONS:
                continue
            q = scope.get(name, {"$or": [{"library_id": {"$in": libs}}, {"flipbook_id": {"$in": fids}}]})
            rows = [clean(x) async for x in db[name].find(q)]
            if not prime_ok and name == "subscribers":
                rows = [hide_prime(x) for x in rows]
            if not prime_ok and name == "notices":  # Prime reminders name the clients
                rows = [x for x in rows if not str(x.get("kind", "")).startswith("prime")]
            counts[name] = len(rows)
            z.writestr(f"{name}.json", json.dumps(rows, ensure_ascii=False, indent=1))
        z.writestr("README.txt", "FlipCraft backup made " + now_iso() + " by " + user.get("email", "") + "\n\n"
                   "One JSON file per collection. Passwords and sign-in links are not included, so after a restore\n"
                   "every colleague and reader sets a new password. Issue PDFs and page images stay in file storage\n"
                   "(Backblaze B2); keep the original PDFs in the firm's drive as well.\n\n"
                   + "\n".join(f"{k}: {v}" for k, v in counts.items()))
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    await db.workspaces.update_one({"id": m["workspace_id"]}, {"$set": {"last_backup": now_iso()}})
    return Response(buf.getvalue(), media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="flipcraft-backup-{stamp}.zip"'})


# ---------------------------------------------------------------- "Was this useful?"
class UsefulIn(BaseModel):
    flipbook_id: str = Field(max_length=40)
    visitor: str = Field(pattern=r"^[a-f0-9]{16,64}$")
    on: bool = True


@api.post("/public/libraries/{slug}/useful")
async def mark_useful(slug: str, body: UsefulIn):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "items": 1})
    if not lib or body.flipbook_id not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Issue not found")
    key = {"flipbook_id": body.flipbook_id, "visitor": body.visitor}
    if body.on:
        await db.reactions.update_one(key, {"$setOnInsert": {"at": now_iso()}}, upsert=True)
    else:
        await db.reactions.delete_one(key)
    return {"ok": True}


# Share links point here so LinkedIn and WhatsApp show the issue's cover and title,
# then the visitor is sent on to the library itself.
FRONTEND_URL = os.environ.get("FRONTEND_URL", "https://flipcraft.onrender.com").rstrip("/")


def public_base(request: Request) -> str:
    base = str(request.base_url).rstrip("/")
    if request.headers.get("x-forwarded-proto") == "https":
        base = base.replace("http://", "https://", 1)
    return base


def flat_heads(toc: list) -> list:
    """Contents-page headlines in reading order; their index is the 'h' in share links."""
    return [{"title": h["title"], "section": s["section"], "page": h.get("page")} for s in (toc or []) for h in s.get("items", [])]


def issue_name(it: dict) -> str:
    return f"{it['kind']}, {it['label']}" if it.get("special") and it.get("date") else it.get("label", "")


PREVIEW_BOTS = re.compile(r"WhatsApp|facebookexternalhit|Facebot|meta-externalagent|LinkedInBot|Twitterbot|Slackbot|TelegramBot|Discordbot|SkypeUriPreview|Googlebot|bingbot|Applebot|redditbot|Pinterest|vkShare|W3C_Validator", re.I)


@api.get("/share/{slug}")
async def share_page(slug: str, request: Request, issue: str = "", page: int = 0, h: int = -1, via: str = "", reel: str = ""):
    return await share_html(slug, request, issue, page, h, via, reel)


async def share_html(slug: str, request: Request, issue: str = "", page: int = 0, h: int = -1, via: str = "", reel: str = "", here: str = "", code: str = ""):
    import html as hx
    from urllib.parse import urlencode
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    view = await library_view(lib, public=True)
    brand = view["brand"].get("name") or ""
    short = "".join(w[0] for w in re.findall(r"[A-Z][a-z]*", brand.replace("LLP", "")))[:4]
    it = next((i for i in view["items"] if i["flipbook_id"] == issue), None)
    q = {}
    title = f"{view['title']}" + (f" | {brand}" if brand else "")
    desc = view.get("pitch_text") or view.get("subtitle") or f"Every issue of {view['title']}, searchable in one place."
    if it:
        q["issue"] = it["flipbook_id"]
        name = issue_name(it)
        title = f"{view['title']}: {name}" + (f" | {brand}" if brand else "")
        heads = [s["section"] for s in (it.get("toc") or [])][:5]
        if heads:
            desc = "In this issue: " + ", ".join(heads) + "."
        fh = flat_heads(it.get("toc"))
        if 0 <= h < len(fh):
            head = fh[h]
            q["h"] = str(h)
            if head["page"] is not None:
                page = head["page"] + 1
            title = f"{head['title']} | {short or brand} {view['title']}".strip()
            desc = f"{head['section']}, from {view['title']} {name}. Read the update, then the full issue."
        if page > 1:
            q["page"] = str(page)
    # a video Spot: its own still with a play mark, its title, and the link opens that video in Spots
    rl = await db.reels.find_one({"id": reel, "slug": slug, "deleted": {"$ne": True}, "hidden": {"$ne": True}}, {"_id": 0}) if reel else None
    if rl:
        q = {"view": "spots", "reel": rl["id"]}
        title = rl["title"] + (f" | {short or brand} Spots" if (short or brand) else "")
        desc = rl.get("caption") or f"A short video from {view['title']}."
    # Where the library is open by invitation, the link carries the code of the one item it opens.
    bot = bool(PREVIEW_BOTS.search(request.headers.get("user-agent", "")))
    if lib.get("invite_only") and q and not bot:
        # links made before short ones existed get their code here, a few a day for each visitor,
        # so counting through an issue's updates doesn't open them one by one
        code = code or await short_code({"slug": slug, "issue": q.get("issue", ""), "h": int(q.get("h", -1)), "page": 0, "reel": q.get("reel", "")},
                                        f"oldlink:{client_ip(request)}", 10, 86400)
        if code:
            q["s"] = code
    if via in CHANNELS:
        q["via"] = via
    target = f"{FRONTEND_URL}/library/{slug}" + (f"?{urlencode(q)}" if q else "")
    img_q = {k: v for k, v in q.items() if k in ("issue", "h")}
    image = f"{public_base(request)}/api/og/{slug}.jpg" + (f"?{urlencode(img_q)}" if img_q else "")
    size = (1200, 627)
    if rl and rl.get("poster"):
        image = f"{public_base(request)}/api/og/reel/{rl['id']}.jpg"
        size = (800, 800)
        asyncio.create_task(reel_og_bytes(rl))
    else:
        asyncio.create_task(og_bytes(slug, img_q.get("issue", ""), int(img_q.get("h", -1))))  # have it ready when the crawler asks
    e = lambda v: hx.escape(v, quote=True)
    # Link previews (WhatsApp, LinkedIn...) read this page itself. They must not be sent on to the
    # reader site, whose own page carries no per-link picture: og:url names this page, and only
    # people get the redirect.
    here = here or f"{public_base(request)}/api/share/{slug}" + (f"?{request.url.query}" if request.url.query else "")
    # people move on by script; the meta refresh is only for a browser without scripts, so a preview
    # reader that doesn't say who it is still stays here and reads the tags
    go = "" if bot else f"""<noscript><meta http-equiv="refresh" content="0;url={e(target)}"></noscript>"""
    script = "" if bot else f"<script>location.replace({json.dumps(target)})</script>"
    body = f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
<meta property="og:type" content="article"><meta property="og:site_name" content="{e(brand or view['title'])}">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(desc)}"><meta property="og:url" content="{e(here)}">
<meta property="og:image" content="{e(image)}"><meta property="og:image:secure_url" content="{e(image)}"><meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="{size[0]}"><meta property="og:image:height" content="{size[1]}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="{e(image)}">
{go}
</head><body><p><a href="{e(target)}">Open {e(view['title'])}</a></p>
{script}</body></html>"""
    return HTMLResponse(body)


# A branded 1200x627 card for LinkedIn/WhatsApp previews: the headline (or the
# issue's month), the sections inside, the logo, and the cover on the right.
og_cache: Dict[str, bytes] = {}
FONT_DIR = ROOT_DIR / "fonts"


async def cached_local(path: str) -> Optional[Path]:
    if not path:
        return None
    local = CACHE_DIR / hashlib.sha1(path.encode()).hexdigest()
    if not local.exists():
        try:
            await asyncio.to_thread(download_to, path, local)
        except Exception:
            return None
    return local


def render_og(brand: dict, lib_title: str, pitch: str, kicker: str, headline: str, sub: str, cover: Optional[Path], logo: Optional[Path]) -> bytes:
    from PIL import Image, ImageDraw, ImageFont, ImageFilter
    import io
    W, H = 1200, 627
    hexv = (brand.get("color") or "#204262").lstrip("#")
    try:
        navy = tuple(int(hexv[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        navy = (32, 66, 98)
    ink = (10, 22, 38)
    img = Image.new("RGB", (W, H), ink)
    grad = Image.linear_gradient("L").rotate(90).resize((W, H))  # dark left -> brand right
    img = Image.composite(Image.new("RGB", (W, H), navy), img, grad.point(lambda v: int(v * 0.85)))
    d = ImageDraw.Draw(img)
    f = lambda name, size: ImageFont.truetype(str(FONT_DIR / f"Roboto-{name}.ttf"), size)
    mist = (157, 184, 212)
    # cover on the right, slightly lifted
    text_right = W - 72
    if cover and cover.exists():
        try:
            c = Image.open(cover).convert("RGB")
            ch = 500
            cw = int(c.width * ch / c.height)
            c = c.resize((cw, ch), Image.LANCZOS)
            x, y = W - cw - 64, (H - ch) // 2
            shadow = Image.new("L", (cw + 80, ch + 80), 0)
            ImageDraw.Draw(shadow).rectangle((40, 50, cw + 40, ch + 40), fill=150)
            shadow = shadow.filter(ImageFilter.GaussianBlur(22))
            img.paste((0, 0, 0), (x - 40, y - 40), shadow)
            img.paste(c, (x, y))
            text_right = x - 56
        except Exception:
            pass
    left = 72
    # brand barcode, as on the slides
    for i in range(9):
        hgt = [26, 18, 22, 34, 22, 18, 26, 14, 20][i]
        d.rectangle((left + i * 7, 86 - hgt, left + i * 7 + 2, 86), fill=(255, 255, 255))
    d.text((left + 82, 62), kicker.upper(), font=f("Medium", 20), fill=mist, spacing=4)

    def wrap(text, font, width, lines):
        words, out, cur = text.split(), [], ""
        for w in words:
            t = (cur + " " + w).strip()
            if d.textlength(t, font=font) <= width:
                cur = t
            else:
                out.append(cur)
                cur = w
                if len(out) == lines:
                    break
        if len(out) < lines and cur:
            out.append(cur)
        if len(out) == lines and " ".join(out) != text:
            while d.textlength(out[-1] + "...", font=font) > width and " " in out[-1]:
                out[-1] = out[-1].rsplit(" ", 1)[0]
            out[-1] += "..."
        return out

    width = text_right - left
    size = 58 if len(headline) < 70 else 48
    hf = f("Light", size)
    y = 150
    for line in wrap(headline, hf, width, 4):
        d.text((left, y), line, font=hf, fill=(255, 255, 255))
        y += int(size * 1.18)
    if sub:
        y += 18
        for line in wrap(sub, f("Regular", 26), width, 2):
            d.text((left, y), line, font=f("Regular", 26), fill=(205, 218, 232))
            y += 36
    # footer: logo + pitch line
    fy = H - 86
    if logo and logo.exists():
        try:
            lg = Image.open(logo).convert("RGBA")
            white = Image.new("RGBA", lg.size, (255, 255, 255, 255))
            white.putalpha(lg.getchannel("A"))
            white.thumbnail((210, 52), Image.LANCZOS)
            img.paste(white, (left, fy), white)
            if pitch:
                d.text((left + white.width + 28, fy + (white.height - 24) // 2), pitch, font=f("Regular", 22), fill=mist)
        except Exception:
            pass
    elif pitch:
        d.text((left, fy), pitch, font=f("Regular", 22), fill=mist)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=84, optimize=True, progressive=True)  # small: WhatsApp drops slow or heavy previews
    return out.getvalue()


async def og_bytes(slug: str, issue: str = "", h: int = -1) -> Optional[bytes]:
    """The preview card, from memory, then from storage (survives the free server
    sleeping), and only drawn when neither has it."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        return None
    view = await library_view(lib, public=True)
    brand = view["brand"]
    it = next((i for i in view["items"] if i["flipbook_id"] == issue), None) or next((i for i in view["items"] if not i.get("special")), None)
    key = f"v2:{slug}:{issue}:{it and it['flipbook_id']}:{h}:{view.get('pitch_title')}:{brand.get('logo')}:{brand.get('color')}"
    stored = f"og/{hashlib.sha1(key.encode()).hexdigest()}.jpg"
    if key not in og_cache:
        local = CACHE_DIR / hashlib.sha1(stored.encode()).hexdigest()
        try:  # a stored card is one GET; a missing one fails that same GET, no separate check
            if not local.exists():
                await asyncio.to_thread(download_to, stored, local)
            og_cache[key] = local.read_bytes()
        except Exception:
            pass
    if key not in og_cache:
        kicker, headline, sub = view["title"], view["title"], view.get("pitch_text") or ""
        if it:
            kicker = f"{view['title']}  |  {issue_name(it)}"
            fh = flat_heads(it.get("toc"))
            if issue and 0 <= h < len(fh):
                headline, sub = fh[h]["title"], fh[h]["section"]
            elif issue:
                headline = issue_name(it)
                sub = "In this issue: " + ", ".join(s["section"] for s in (it.get("toc") or [])[:4]) if it.get("toc") else ""
            else:
                kicker, headline = view["title"], view.get("pitch_title") or view["title"]
        cover = await cached_local(it["cover"]) if it else None
        logo = await cached_local(brand.get("logo") or "")
        og_cache[key] = await asyncio.to_thread(render_og, brand, view["title"], view.get("pitch_title") or "", kicker, headline, sub, cover, logo)
        try:
            await asyncio.to_thread(put_object, stored, og_cache[key], "image/jpeg")
        except Exception:
            logger.warning("Could not store preview card %s", stored)
        if len(og_cache) > 300:
            og_cache.pop(next(iter(og_cache)))
    return og_cache[key]


@api.get("/og/{slug}.{ext}")
async def og_card(slug: str, ext: str, issue: str = "", h: int = -1):
    if ext not in ("jpg", "png"):
        raise HTTPException(status_code=404, detail="Not found")
    data = await og_bytes(slug, issue, h)
    if data is None:
        raise HTTPException(status_code=404, detail="Library not found")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


# The preview for a shared video Spot: the reel's own still, upright like a reel, with a play mark.
async def reel_og_bytes(rl: dict) -> Optional[bytes]:
    key = f"reel:{rl['id']}"
    if key in og_cache:
        return og_cache[key]
    local = await cached_local(rl.get("poster", ""))
    if not local:
        return None

    def draw() -> bytes:
        import io
        from PIL import Image, ImageDraw
        W, H = 800, 800  # square: WhatsApp shows it whole, the way it shows a reel link
        im = Image.open(local).convert("RGB")
        sc = max(W / im.width, H / im.height)
        im = im.resize((max(W, round(im.width * sc)), max(H, round(im.height * sc))), Image.LANCZOS)
        im = im.crop(((im.width - W) // 2, (im.height - H) // 2, (im.width - W) // 2 + W, (im.height - H) // 2 + H))
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(ov)
        cx, cy, rad = W // 2, H // 2, 82
        d.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), fill=(0, 0, 0, 110), outline=(255, 255, 255, 235), width=5)
        d.polygon([(cx - 24, cy - 38), (cx - 24, cy + 38), (cx + 42, cy)], fill=(255, 255, 255, 245))
        out = Image.alpha_composite(im.convert("RGBA"), ov).convert("RGB")
        buf = io.BytesIO()
        out.save(buf, "JPEG", quality=84)
        return buf.getvalue()
    data = await asyncio.to_thread(draw)
    og_cache[key] = data
    while len(og_cache) > 64:
        og_cache.pop(next(iter(og_cache)))
    return data


@api.get("/og/reel/{rid}.jpg")
async def reel_og(rid: str):
    rl = await db.reels.find_one({"id": rid, "deleted": {"$ne": True}, "hidden": {"$ne": True}}, {"_id": 0})
    data = await reel_og_bytes(rl) if rl else None
    if data is None:
        raise HTTPException(status_code=404, detail="Not found")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


# ---------------------------------------------------------------- dates to act on
@api.get("/libraries/{lid}/items/{fid}/deadline-suggestions")
async def deadline_suggestions(lid: str, fid: str, ohash: str = Depends(require_owner)):
    from deadlines import suggest
    lib = await owned_library(lid, ohash)
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == fid), None)
    if not item:
        raise HTTPException(status_code=404, detail="Issue not found in this library")
    fb = await owned_flipbook(fid, ohash)
    texts = {t["page"]: t.get("text", "") async for t in db.pagetext.find({"flipbook_id": fid}, {"_id": 0, "page": 1, "text": 1})}
    pages = [texts.get(i, "") for i in range(fb.get("page_count", 0))]
    return await asyncio.to_thread(suggest, pages, item.get("date") or "", fb.get("toc", []))


# ---------------------------------------------------------------- add to home screen
# Each library can be saved to a phone's home screen as its own app: a manifest
# for Android/Chrome and a square brand icon (also used as the iPhone icon).
icon_cache: Dict[str, bytes] = {}


def make_icon(logo_file: Optional[Path], color: str, size: int) -> bytes:
    from PIL import Image
    import io
    hexv = (color or "#204262").lstrip("#")
    try:
        bg = tuple(int(hexv[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        bg = (32, 66, 98)
    img = Image.new("RGBA", (size, size), bg + (255,))
    if logo_file and logo_file.exists():
        try:
            logo = Image.open(logo_file).convert("RGBA")
            alpha = logo.getchannel("A")
            white = Image.new("RGBA", logo.size, (255, 255, 255, 255))
            white.putalpha(alpha)  # logo drawn in white, like the library header
            box = int(size * 0.62)  # stays inside the safe zone of round/maskable icons
            white.thumbnail((box, box), Image.LANCZOS)
            img.alpha_composite(white, ((size - white.width) // 2, (size - white.height) // 2))
        except Exception:
            pass
    out = io.BytesIO()
    img.convert("RGB").save(out, "PNG", optimize=True)
    return out.getvalue()


@api.get("/icon/{slug}/{size}.png")
async def library_icon(slug: str, size: int):
    if size not in (180, 192, 512):
        raise HTTPException(status_code=404, detail="Icon not found")
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "owner_hash": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    brand = await get_brand(lib["owner_hash"]) or {}
    key = f"{slug}:{size}:{brand.get('logo', '')}:{brand.get('color', '')}"
    if key not in icon_cache:
        local = None
        if brand.get("logo"):
            local = CACHE_DIR / hashlib.sha1(brand["logo"].encode()).hexdigest()
            if not local.exists():
                try:
                    await asyncio.to_thread(download_to, brand["logo"], local)
                except Exception:
                    local = None
        icon_cache[key] = await asyncio.to_thread(make_icon, local, brand.get("color") or "#204262", size)
    return Response(icon_cache[key], media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@api.get("/manifest/{slug}.webmanifest")
async def library_manifest(slug: str, request: Request):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "owner_hash": 1, "title": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    brand = await get_brand(lib["owner_hash"]) or {}
    name = brand.get("name") or ""
    short = "".join(w[0] for w in re.findall(r"[A-Z][a-z]*", name.replace("LLP", "")) if w)[:4]
    base = str(request.base_url).rstrip("/")
    if request.headers.get("x-forwarded-proto") == "https":
        base = base.replace("http://", "https://", 1)
    words = lib["title"].split()
    manifest = {
        "name": f"{short} {lib['title']}".strip() if short else lib["title"],
        "short_name": (words[-1] if len(lib["title"]) > 12 else lib["title"])[:12],
        "start_url": f"{FRONTEND_URL}/library/{slug}",
        "scope": f"{FRONTEND_URL}/library/{slug}",
        "id": f"{FRONTEND_URL}/library/{slug}",
        "display": "standalone",
        "background_color": "#0a1626",
        "theme_color": "#0a1626",
        "icons": [{"src": f"{base}/api/icon/{slug}/{n}.png", "sizes": f"{n}x{n}", "type": "image/png", "purpose": "any maskable"} for n in (192, 512)],
    }
    return JSONResponse(manifest, media_type="application/manifest+json")


# ---------------------------------------------------------------- calendar files and the issue email
@api.get("/ics/{slug}/{fid}.ics")
async def issue_ics(slug: str, fid: str, i: int = -1):
    from mailer import ics
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    item = next((x for x in (lib or {}).get("items", []) if x["flipbook_id"] == fid), None)
    if not item or not item.get("deadlines"):
        raise HTTPException(status_code=404, detail="No dates for this issue")
    ds = sorted(item["deadlines"], key=lambda d: d["date"])
    if i >= 0:
        ds = ds[i:i + 1]
    link = f"{FRONTEND_URL}/library/{slug}?issue={fid}"
    events = [{**d, "note": f"From {lib['title']} {item.get('label', '')}: {link}"} for d in ds]
    body = ics(events, prodid=f"FlipCraft {lib['title']}", url=link)
    return Response(body, media_type="text/calendar; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{slugify(lib["title"])}-dates.ics"'})


@api.get("/logo/{slug}/white.png")
async def white_logo(slug: str):
    """The brand logo in white on transparent, for dark email headers."""
    from PIL import Image
    import io
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "owner_hash": 1})
    brand = (await get_brand(lib["owner_hash"]) or {}) if lib else {}
    local = await cached_local(brand.get("logo") or "")
    if not local:
        raise HTTPException(status_code=404, detail="No logo")
    def make():
        lg = Image.open(local).convert("RGBA")
        white = Image.new("RGBA", lg.size, (255, 255, 255, 255))
        white.putalpha(lg.getchannel("A"))
        white.thumbnail((480, 120), Image.LANCZOS)
        out = io.BytesIO()
        white.save(out, "PNG", optimize=True)
        return out.getvalue()
    return Response(await asyncio.to_thread(make), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


BREVO_KEY = os.environ.get("BREVO_API_KEY", "")
EMAIL_FROM = os.environ.get("EMAIL_FROM", "")
EMAIL_FROM_NAME = os.environ.get("EMAIL_FROM_NAME", "")


def unsub_token(sid: str) -> str:
    import hmac
    return hmac.new((JWT_SECRET or "x").encode(), f"unsub:{sid}".encode(), hashlib.sha256).hexdigest()[:24]


async def build_issue_email(lib: dict, fid: str, request: Request):
    from mailer import compose
    view = await library_view(lib, public=True)
    item = next((i for i in view["items"] if i["flipbook_id"] == fid), None)
    if not item:
        raise HTTPException(status_code=404, detail="Issue not found in this library (is it still processing?)")
    raw = next((i for i in lib.get("items", []) if i["flipbook_id"] == fid), {})
    item = {**item, "deadlines": raw.get("deadlines", [])}
    base = public_base(request)
    slug = lib["slug"]
    share = f"{base}/api/share/{slug}?issue={fid}&via=email"
    links = {
        "issue": share,
        "head": lambda i: f"{share}&h={i}",
        "ics": lambda i: f"{base}/api/ics/{slug}/{fid}.ics?i={i}",
        "ics_all": f"{base}/api/ics/{slug}/{fid}.ics",
        "logo": f"{base}/api/logo/{slug}/white.png" if view["brand"].get("logo") else "",
        "site": view["brand"].get("website") or "",
        "listen": f"{FRONTEND_URL}/library/{slug}?issue={fid}&listen=1&via=email",
    }
    return view, item, links


class EmailSend(BaseModel):
    flipbook_id: str = Field(max_length=40)
    test_to: Optional[str] = Field(None, max_length=200)
    resend: bool = False


@api.get("/libraries/{lid}/email/preview")
async def email_preview(lid: str, flipbook_id: str, request: Request, ohash: str = Depends(require_owner)):
    from mailer import compose
    lib = await owned_library(lid, ohash)
    view, item, links = await build_issue_email(lib, flipbook_id, request)
    links["powered"] = f"{FRONTEND_URL}/signup?ref={lib['slug']}" if view.get("show_badge") else ""
    subject, body, _ = compose(lib=view, item=item, heads=flat_heads(item.get("toc")), links=links, unsub="#")
    count = await db.subscribers.count_documents({"library_id": lid, "status": {"$ne": "unsubscribed"}, "newsletter": {"$ne": False}})
    last = await db.campaigns.find_one({"library_id": lid, "flipbook_id": flipbook_id}, {"_id": 0}, sort=[("sent_at", -1)])
    return {"subject": subject, "html": body, "recipients": count, "configured": bool(BREVO_KEY and EMAIL_FROM),
            "from": f"{EMAIL_FROM_NAME or view['brand'].get('name') or ''} <{EMAIL_FROM}>" if EMAIL_FROM else "", "last_sent": last}


@api.post("/libraries/{lid}/email/send")
async def email_send(lid: str, body: EmailSend, request: Request, ohash: str = Depends(require_owner)):
    import httpx
    from mailer import compose
    if not (BREVO_KEY and EMAIL_FROM):
        raise HTTPException(status_code=400, detail="Email isn't connected yet. Add BREVO_API_KEY and EMAIL_FROM to the server settings.")
    lib = await owned_library(lid, ohash)
    view, item, links = await build_issue_email(lib, body.flipbook_id, request)
    base = public_base(request)
    if body.test_to:
        email = body.test_to.strip().lower()
        if not EMAIL_RE.match(email):
            raise HTTPException(status_code=400, detail="Please enter a valid email address")
        people = [{"email": email, "name": "", "id": ""}]
    else:
        if not body.resend and await db.campaigns.find_one({"library_id": lid, "flipbook_id": body.flipbook_id, "test": False}, {"_id": 1}):
            raise HTTPException(status_code=409, detail="This issue has already been emailed to subscribers.")
        people = [s async for s in db.subscribers.find({"library_id": lid, "status": {"$ne": "unsubscribed"}, "newsletter": {"$ne": False}}, {"_id": 0, "email": 1, "name": 1, "id": 1})]
        if not people:
            raise HTTPException(status_code=400, detail="There are no subscribers yet.")
    links["powered"] = f"{FRONTEND_URL}/signup?ref={lib['slug']}" if view.get("show_badge") else ""
    subject, html_body, text_body = compose(lib=view, item=item, heads=flat_heads(item.get("toc")), links=links, unsub="{{params.unsub}}")
    sender = {"email": EMAIL_FROM, "name": EMAIL_FROM_NAME or view["brand"].get("name") or view["title"]}
    sent, failed = 0, []
    async with httpx.AsyncClient(timeout=30) as client:
        for i in range(0, len(people), 90):
            chunk = people[i:i + 90]
            versions = []
            for p in chunk:
                unsub = f"{base}/api/unsubscribe/{p['id']}/{unsub_token(p['id'])}" if p["id"] else f"{FRONTEND_URL}/library/{lib['slug']}"
                versions.append({"to": [{"email": p["email"], **({"name": p["name"]} if p.get("name") else {})}], "params": {"unsub": unsub},
                                 "headers": {"List-Unsubscribe": f"<{unsub}>"}})
            r = await client.post("https://api.brevo.com/v3/smtp/email", headers={"api-key": BREVO_KEY, "accept": "application/json"},
                                  json={"sender": sender, "subject": subject, "htmlContent": html_body, "textContent": text_body, "messageVersions": versions})
            if r.status_code >= 300:
                failed.append(r.text[:300])
                logger.warning("Brevo send failed: %s", r.text[:300])
            else:
                sent += len(chunk)
    if not sent:
        raise HTTPException(status_code=502, detail="The email service refused the message: " + (failed[0] if failed else "unknown error"))
    await db.campaigns.insert_one({"library_id": lid, "flipbook_id": body.flipbook_id, "sent_at": now_iso(), "count": sent, "test": bool(body.test_to)})
    return {"ok": True, "sent": sent, "failed": len(failed)}


@api.get("/unsubscribe/{sid}/{token}")
async def unsubscribe(sid: str, token: str):
    import hmac
    ok = hmac.compare_digest(token, unsub_token(sid))
    sub = await db.subscribers.find_one({"id": sid}, {"_id": 0, "library_id": 1}) if ok else None
    if sub:
        await db.subscribers.update_one({"id": sid}, {"$set": {"status": "unsubscribed", "updated_at": now_iso()}})
    msg = "You've been unsubscribed. You won't receive these emails any more." if sub else "This unsubscribe link isn't valid."
    return HTMLResponse(f"""<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title>
<body style="margin:0;font-family:Roboto,Segoe UI,Arial,sans-serif;background:#0a1626;color:#fff;display:grid;place-items:center;min-height:100vh;text-align:center;padding:24px">
<div><h1 style="font-weight:300;font-size:28px;margin:0 0 10px">{'Done' if sub else 'Sorry'}</h1><p style="color:#9db8d4;font-size:16px;max-width:420px">{msg}</p></div></body>""")


# ---------------------------------------------------------------- subscribers (leads)
class SubscribeIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=5, max_length=200)
    organisation: str = Field("", max_length=160)
    phone: str = Field("", max_length=40)
    interests: List[str] = Field(default_factory=list, max_length=12)
    message: str = Field("", max_length=1000)
    issue: str = Field("", max_length=40)
    website: str = Field("", max_length=200)  # honeypot: people never see this field
    wants_credentials: bool = False
    source: Literal["subscribe", "ask"] = "subscribe"
    newsletter: bool = True
    transcript: List[Dict[str, str]] = Field(default_factory=list, max_length=8)


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")


def keep_known(prev: Optional[dict], doc: dict, keys: tuple) -> None:
    """Typing an email that is already on file never changes that person's name or details:
    anyone can type any address, so only empty fields are filled in."""
    for k in keys:
        if prev and prev.get(k):
            doc.pop(k, None)


@api.post("/public/libraries/{slug}/subscribe")
async def subscribe(slug: str, body: SubscribeIn, request: Request, background: BackgroundTasks):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if body.website:
        return {"ok": True}
    if await over_limit(f"sub:{client_ip(request)}", 8, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    # A repeat sign-up only adds to what we know; it never blanks earlier answers.
    doc = {"name": body.name.strip(), "updated_at": now_iso()}
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "status": 1, "name": 1, "organisation": 1, "phone": 1})
    if prev and prev.get("status") == "unsubscribed":
        doc["status"] = "new"
    for k in ("organisation", "phone", "message", "issue"):
        v = getattr(body, k).strip()
        if v:
            doc[k] = v
    keep_known(prev, doc, ("name", "organisation", "phone"))
    insert = {"id": uuid.uuid4().hex[:12], "owner_hash": lib["owner_hash"], "created_at": now_iso()}
    if "status" not in doc:
        insert["status"] = "new"
    upd = {"$set": doc, "$setOnInsert": insert}
    if body.wants_credentials:
        doc["wants_credentials"] = True
    if (body.wants_credentials or body.source == "ask") and prev and prev.get("status") in ("contacted", "added"):
        doc["status"] = "new"  # a fresh request should be seen again
        insert.pop("status", None)
    if body.source == "ask":
        # "Discuss with us" from an Ask answer: a conversation request, not a newsletter sign-up
        # unless they ticked the box.
        doc["source"] = "ask"
        doc["transcript"] = [{"q": (t.get("q") or "")[:600], "a": (t.get("a") or "")[:2000]} for t in body.transcript][-6:]
        doc["asked_at"] = now_iso()
        if body.newsletter:
            doc["newsletter"] = True
        elif not prev:
            insert["newsletter"] = False
    elif body.newsletter:
        doc["newsletter"] = True
    interests = list(dict.fromkeys(personal.clean_topic(i) for i in body.interests if i.strip()))
    if interests:
        upd["$addToSet"] = {"interests": {"$each": interests}}
    await db.subscribers.update_one({"library_id": lib["id"], "email": email}, upd, upsert=True)
    sub = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "id": 1})
    if body.wants_credentials or body.source == "ask":
        background.add_task(tell_request, lib, sub["id"], "talk" if body.source == "ask" else "credentials")
    # A subscriber is remembered on this device like an archive reader, so the library can
    # put their topics first from the next visit.
    own = not prev and not await lead_waiting(lib, email)
    return {"ok": True, "token": make_reader_token(sub["id"], lib["id"], own=own), "name": (prev or {}).get("name") or body.name.strip()}


@api.get("/libraries/{lid}/subscribers")
async def list_subscribers(lid: str, ohash: str = Depends(require_manager), authorization: Optional[str] = Header(None)):
    lib = await owned_library(lid, ohash)
    prime_ok = await prime_of(authorization)
    with_pw = {x["id"] async for x in db.subscribers.find({"library_id": lid, "password_hash": {"$exists": True}}, {"_id": 0, "id": 1})}
    subs = await db.subscribers.find({"library_id": lid}, {"_id": 0, "password_hash": 0}).sort("created_at", -1).to_list(5000)
    labels = {i["flipbook_id"]: issue_name(i) for i in lib.get("items", [])}
    reads: Dict[str, list] = {}
    async for r in db.readlog.find({"library_id": lid}, {"_id": 0}):
        reads.setdefault(r["sid"], []).append({"flipbook_id": r["flipbook_id"], "label": labels.get(r["flipbook_id"], "Removed issue"),
                                               "opens": r.get("opens", 0), "downloads": r.get("downloads", 0), "seconds": round(r.get("seconds", 0)), "last": r.get("last")})
    scores = await learned_scores(lib, [s_["id"] for s_ in subs])
    questions: Dict[str, list] = {}
    async for q in db.asks.find({"library_id": lid, "sid": {"$exists": True}}, {"_id": 0, "sid": 1, "question": 1, "created_at": 1}).sort("created_at", -1):
        questions.setdefault(q["sid"], []).append({"q": q["question"], "at": q["created_at"]})
    for s_ in subs:
        s_["reads"] = sorted(reads.get(s_["id"], []), key=lambda x: x.get("last") or "", reverse=True)
        sc = scores.get(s_["id"], {})
        s_["follows"] = personal.top_learned(sc, s_.get("interests", []) or [], n=5)
        s_["topic_scores"] = {k: round(v, 1) for k, v in sc.items()}
        s_["asked"] = questions.get(s_["id"], [])[:20]
        s_["has_password"] = s_["id"] in with_pw
        s_["group"] = reader_group(s_ if prime_ok else hide_prime(s_))
    return subs if prime_ok else [hide_prime(x) for x in subs]


@api.post("/libraries/{lid}/subscribers/{sid}/reset")
async def reset_subscriber_password(lid: str, sid: str, ohash: str = Depends(require_manager)):
    """For a reader who can't use the emailed link: a temporary password the firm passes on
    by phone or message. The reader is asked to choose their own once they sign in with it."""
    await owned_library(lid, ohash)
    sub = await db.subscribers.find_one({"library_id": lid, "id": sid}, {"_id": 0, "id": 1})
    if not sub:
        raise HTTPException(status_code=404, detail="Subscriber not found")
    pw = temp_password()
    await db.subscribers.update_one({"id": sid}, {"$set": {"password_hash": bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode(), "must_change": True, "updated_at": now_iso(), **proven_now(), **sessions_restart()}})
    return {"password": pw}  # the firm hands it to the reader in person: as good as a personal link



class SubscriberUpdate(BaseModel):
    status: Literal["new", "contacted", "added", "unsubscribed"]


@api.put("/libraries/{lid}/subscribers/{sid}")
async def update_subscriber(lid: str, sid: str, body: SubscriberUpdate, ohash: str = Depends(require_manager)):
    await owned_library(lid, ohash)
    res = await db.subscribers.update_one({"library_id": lid, "id": sid}, {"$set": {"status": body.status}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Subscriber not found")
    return {"ok": True}


@api.delete("/libraries/{lid}/subscribers/{sid}")
async def delete_subscriber(lid: str, sid: str, ohash: str = Depends(require_manager)):
    await owned_library(lid, ohash)
    await erase_reader(lid, sid)
    return {"ok": True}


async def erase_reader(lid: str, sid: str) -> None:
    """Everything kept about one reader of one library: their record, desk, comments,
    reading history and the questions they asked."""
    await db.subscribers.delete_one({"library_id": lid, "id": sid})
    await db.desk.delete_many({"library_id": lid, "sid": sid})
    await db.comments.delete_many({"library_id": lid, "sid": sid})
    await db.readlog.delete_many({"sid": sid})
    await db.asks.delete_many({"library_id": lid, "sid": sid})
    await db.asks_removed.delete_many({"library_id": lid, "sid": sid})
    await db.pulse.delete_many({"library_id": lid, "sid": sid})
    await db.lens_personal.delete_many({"library_id": lid, "sid": sid})
    gone = await db.material.find_one({"library_id": lid, "scope": "reader", "key": sid}, {"_id": 0, "files": 1}) or {}
    await drop_stored([f["path"] for f in gone.get("files", []) if f.get("path")])
    await db.material.delete_many({"library_id": lid, "scope": "reader", "key": sid})
    async for d in db.prime_input.find({"library_id": lid, "sid": sid}, {"_id": 0, "files": 1}):
        await drop_stored([f["path"] for f in d.get("files", []) if f.get("path")])
    await db.prime_input.delete_many({"library_id": lid, "sid": sid})
    await db.prepared.delete_many({"library_id": lid, "sid": sid})
    await db.push_subs.delete_many({"kind": "reader", "library_id": lid, "sid": sid})
    await db.notices.delete_many({"library_id": lid, "ref": sid})
    await db.invites.update_many({"library_id": lid, "used_by": sid}, {"$unset": {"for_name": "", "for_email": ""}})
    await db.invites.update_many({"library_id": lid, "by_sid": sid, "used_by": None}, {"$set": {"revoked": True}})


# The library page is the same for every reader, and on an issue day hundreds open it within
# minutes. Built once and kept for 30 seconds, the small server answers it from memory instead
# of rebuilding it from the database for each reader. Staff changes show within 30 seconds.
LIBRARY_TTL = 30
library_cache: Dict[str, tuple] = {}


@api.get("/public/libraries/{slug}")
async def public_library(slug: str, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    key = (id(db), slug)
    hit = library_cache.get(key)
    if hit and time.monotonic() - hit[0] < LIBRARY_TTL and not hit[1]["invite_only"]:
        return hit[1]
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if not await is_in(lib, x_reader, authorization):
        # the welcome page: the name and the look, and nothing of what is inside
        brand = await get_brand(lib["owner_hash"])
        return {"id": lib["id"], "slug": slug, "title": lib["title"], "subtitle": lib.get("subtitle", ""), "pitch_title": lib.get("pitch_title", ""),
                "invite_only": True, "locked": True, "items": [], "shelves": [], "colleagues_only": invites.settings(lib)["colleagues_only"], "domain": TEAM_DOMAINS[0] if TEAM_DOMAINS else "",
                "brand": Brand(**brand).model_dump() if brand else Brand().model_dump(), "desk_email": mail_ready()}
    if hit and time.monotonic() - hit[0] < LIBRARY_TTL:
        return hit[1]
    asyncio.create_task(warm_ask(slug))  # a reader who opens the library may ask next: have the pages ready
    view = await library_view(lib, public=True)
    library_cache[key] = (time.monotonic(), view)
    return view


async def warm_ask(slug: str) -> None:
    """Load the library's page text and build the Ask index in the background, so the
    first question doesn't wait for them."""
    try:
        data = await library_pages(slug)
        if data and "ask_index" not in data:
            data["ask_index"] = await asyncio.to_thread(ask_mod.build_index, data["pages"])
    except Exception as e:
        logger.warning("Ask warm-up for %s failed: %s", slug, e)


# Search: page texts for a library are loaded once and kept in memory for a few minutes.
search_cache: Dict[str, dict] = {}
STOP = {"the", "a", "an", "of", "and", "or", "to", "in", "on", "for", "is", "are", "what", "how", "about", "with", "by", "from", "at", "be"}


async def library_pages(slug: str) -> Optional[dict]:
    hit = search_cache.get(slug)
    if hit and (datetime.now(timezone.utc) - hit["at"]).total_seconds() < 600:
        return hit
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        return None
    meta = {i["flipbook_id"]: i for i in lib.get("items", [])}
    ready = {b["id"]: b async for b in db.flipbooks.find({"id": {"$in": list(meta)}, "is_deleted": False, "status": "ready"}, {"_id": 0, "id": 1, "thumbs": 1})}
    pages = [{**p, "text": clean_page_text(p["text"])} async for p in db.pagetext.find({"flipbook_id": {"$in": list(ready)}}, {"_id": 0})]
    entry = {"at": datetime.now(timezone.utc), "meta": meta, "ready": ready, "pages": pages,
             "lib_id": lib["id"], "gate": gate_on(lib), "public_fid": await public_fid_of(lib)}
    search_cache[slug] = entry
    return entry


HEADER_NOISE = re.compile(r"(?i)monthly communique\s*\|\s*[a-z]+\s+\d{4}|page \d+ of \d+|bengalurua?\s*\|\s*a?mumbai")


def clean_page_text(text: str) -> str:
    text = re.sub(r"[\uf000-\uf0ff\u2022\u25aa\u25cf\u27a2]", " ", text)  # PDF bullet glyphs
    return re.sub(r"\s+", " ", HEADER_NOISE.sub(" ", text)).strip()


def make_snippet(text: str, terms: List[str], width: int = 220) -> str:
    low = text.lower()
    pos = min([low.find(t) for t in terms if low.find(t) >= 0] or [0])
    start = max(0, pos - width // 3)
    snip = text[start:start + width]
    return ("…" if start else "") + snip.strip() + ("…" if start + width < len(text) else "")


def lock_results(data: dict, results: List[dict], x_reader: Optional[str], authorization: Optional[str] = None) -> List[dict]:
    """Past issues are for registered readers: a visitor still sees where a match is, but not its text."""
    rd = read_reader(x_reader)
    if not data.get("gate") or (rd and rd.get("lib") == data.get("lib_id")) or read_token(authorization):
        return results
    return [r if r["flipbook_id"] == data.get("public_fid") else {**r, "snippet": "", "locked": True} for r in results]


@api.get("/public/libraries/{slug}/search")
async def search_library(slug: str, q: str = "", x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    q = q.strip()[:120]
    if len(q) < 2:
        return {"query": q, "results": []}
    data = await library_pages(slug)
    if data is None:
        raise HTTPException(status_code=404, detail="Library not found")
    words = [w for w in re.findall(r"[a-z0-9][a-z0-9\-\.]*", q.lower()) if w not in STOP] or [q.lower()]
    phrase = q.lower()
    scored = []
    for p in data["pages"]:
        low = p["text"].lower()
        hits = [low.count(w) for w in words]
        if not all(hits):
            continue
        score = sum(min(h, 5) for h in hits) + (8 if phrase in low else 0) - (4 if p["page"] == 0 else 0)
        scored.append((score, p))
    scored.sort(key=lambda x: (-x[0], data["meta"].get(x[1]["flipbook_id"], {}).get("date", "")), reverse=False)
    results = []
    for score, p in scored[:30]:
        m = data["meta"].get(p["flipbook_id"], {})
        thumbs = data["ready"].get(p["flipbook_id"], {}).get("thumbs", [])
        results.append({"flipbook_id": p["flipbook_id"], "page": p["page"], "label": m.get("label", ""), "kind": m.get("kind", ""),
                        "date": m.get("date", ""), "thumb": thumbs[p["page"]] if p["page"] < len(thumbs) else "",
                        "snippet": make_snippet(p["text"], words), "score": round(score, 1)})
    return {"query": q, "terms": words, "results": lock_results(data, results, x_reader, authorization)}


# Watchlist words: a reader's own terms ("TDS on rent", "SEZ", "194Q"), found in the page text of
# the latest issues. Plain matching, no AI: a word either appears on a page or it doesn't.
WATCH_MAX = 5


def clean_words(words: List[str]) -> List[str]:
    out = []
    for w in words or []:
        w = re.sub(r"\s+", " ", re.sub(r"[^\w\s&/\-\.()]", " ", w or "")).strip()[:40]
        if len(w) >= 2 and w.lower() not in [x.lower() for x in out]:
            out.append(w)
    return out[:WATCH_MAX]


def word_re(w: str):
    # whole words, any spacing or case: "194q" finds "194Q", "tds on rent" finds "TDS  on rent"
    parts = [re.escape(x) for x in w.split()]
    return re.compile(r"(?<![a-z0-9])" + r"\s+".join(parts) + r"(?![a-z0-9])", re.I)


def recent_issue_ids(data: dict, n: int = 4) -> List[str]:
    monthly = [m for m in sort_items(list(data["meta"].values())) if shelf_of(m) == "monthly" and m["flipbook_id"] in data["ready"]]
    return [m["flipbook_id"] for m in monthly[:n]]


@api.get("/public/libraries/{slug}/watch")
async def watch_words(slug: str, words: str = "", x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    data = await library_pages(slug)
    if data is None:
        raise HTTPException(status_code=404, detail="Library not found")
    ws = clean_words(words.split("|"))
    ids = recent_issue_ids(data)
    rank = {fid: i for i, fid in enumerate(ids)}
    pages = sorted((p for p in data["pages"] if p["flipbook_id"] in rank and p["page"] > 0), key=lambda p: (rank[p["flipbook_id"]], p["page"]))
    out = []
    for w in ws:
        rx, hits = word_re(w), []
        for p in pages:
            m = rx.search(p["text"])
            if not m:
                continue
            m_ = data["meta"].get(p["flipbook_id"], {})
            hits.append({"flipbook_id": p["flipbook_id"], "page": p["page"], "label": m_.get("label", ""),
                         "snippet": make_snippet(p["text"], [m.group(0).lower()], 160)})
            if len(hits) >= 3:
                break
        out.append({"word": w, "results": lock_results(data, hits, x_reader, authorization),
                    "latest": bool(ids) and any(h["flipbook_id"] == ids[0] for h in hits)})
    return {"latest": ids[0] if ids else "", "words": out}


SUGGEST_STOP = STOP | {"page", "communique", "monthly", "shall", "also", "such", "which", "under", "have", "been", "will", "this", "that",
                       "into", "their", "there", "where", "other", "provided", "issued", "regard", "case", "dated", "vide", "said"}


def build_vocab(data: dict) -> Dict[str, tuple]:
    """Terms readers might watch: acronyms (TDS, SEZ), section and form numbers (Section 194Q, GSTR-3B), and common words."""
    counts: Dict[str, int] = {}
    shown: Dict[str, str] = {}
    pat = re.compile(r"(?:Section|Rule|Form|Regulation)\s+\d+[A-Z]{0,3}(?:\(\d+\))?|GSTR-\d+[A-Z]?|\b[A-Z]{2,6}\b|\b[a-z][a-z\-]{3,}\b")
    for p in data["pages"]:
        if p["page"] == 0:
            continue
        for t in pat.findall(p["text"]):
            k = t.lower()
            if k in SUGGEST_STOP or k in MONTHS:
                continue
            counts[k] = counts.get(k, 0) + 1
            if k not in shown or (t.isupper() and not shown[k].isupper()) or t[:1].isupper() and shown[k][:1].islower():
                shown[k] = t
    return {k: (shown[k], c) for k, c in counts.items() if c >= 2}


@api.get("/public/libraries/{slug}/watch/suggest")
async def watch_suggest(slug: str, q: str = ""):
    q = re.sub(r"\s+", " ", q).strip().lower()[:40]
    if len(q) < 2:
        return {"suggestions": []}
    data = await library_pages(slug)
    if data is None:
        raise HTTPException(status_code=404, detail="Library not found")
    if "vocab" not in data:
        data["vocab"] = await asyncio.to_thread(build_vocab, data)
    hits = [(v, c) for k, (v, c) in data["vocab"].items() if k.startswith(q) or (" " in k and any(x.startswith(q) for x in k.split()))]
    hits.sort(key=lambda x: (-x[1], len(x[0])))
    return {"suggestions": [v for v, _ in hits[:8]]}


# Related pages: other issues that share this page's most distinctive terms (TF-IDF, no AI).
RELATED_STOP = STOP | {m for m in MONTHS} | {"page", "communique", "monthly", "dated", "vide", "shall", "also", "such", "which", "under",
                                             "have", "been", "will", "this", "that", "into", "their", "there", "where", "other", "notified",
                                             "notification", "circular", "rules", "rule", "section", "provided", "issued", "regard", "case"}


def _terms(text: str) -> List[str]:
    return [w for w in re.findall(r"[a-z][a-z0-9\-]{2,}", text.lower()) if w not in RELATED_STOP]


def build_vectors(data: dict) -> dict:
    import math
    docs = {}
    df: Dict[str, int] = {}
    for p in data["pages"]:
        if p["page"] == 0:
            continue  # cover pages repeat the contents list
        tf: Dict[str, int] = {}
        for w in _terms(p["text"]):
            tf[w] = tf.get(w, 0) + 1
        docs[(p["flipbook_id"], p["page"])] = tf
        for w in tf:
            df[w] = df.get(w, 0) + 1
    n = max(len(docs), 1)
    vecs = {}
    for key, tf in docs.items():
        v = {w: (1 + math.log(c)) * math.log(n / df[w]) for w, c in tf.items() if 1 < df[w] < n * 0.35}
        top = dict(sorted(v.items(), key=lambda x: -x[1])[:40])
        norm = math.sqrt(sum(x * x for x in top.values())) or 1
        vecs[key] = {w: x / norm for w, x in top.items()}
    return vecs


@api.get("/public/libraries/{slug}/related")
async def related_pages(slug: str, flipbook_id: str, page: int = 1, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    data = await library_pages(slug)
    if data is None:
        raise HTTPException(status_code=404, detail="Library not found")
    if "vectors" not in data:
        data["vectors"] = await asyncio.to_thread(build_vectors, data)
    vecs = data["vectors"]
    pages = [page, page + 1] if page > 0 else [1]
    q: Dict[str, float] = {}
    for pg in pages:
        for w, x in vecs.get((flipbook_id, pg), {}).items():
            q[w] = q.get(w, 0) + x
    if not q:
        return {"results": []}
    scored = []
    for (fid, pg), v in vecs.items():
        if fid == flipbook_id:
            continue
        shared = [w for w in q if w in v]
        if len(shared) < 2:
            continue
        s = sum(q[w] * v[w] for w in shared)
        scored.append((s, fid, pg, sorted(shared, key=lambda w: -q[w] * v[w])[:3]))
    scored.sort(key=lambda x: -x[0])
    out, per_issue = [], {}
    texts = {(p["flipbook_id"], p["page"]): p["text"] for p in data["pages"]}
    for s, fid, pg, terms in scored:
        if s < 0.1 or per_issue.get(fid, 0) >= 1:
            continue
        per_issue[fid] = 1
        m = data["meta"].get(fid, {})
        thumbs = data["ready"].get(fid, {}).get("thumbs", [])
        out.append({"flipbook_id": fid, "page": pg, "label": m.get("label", ""), "kind": m.get("kind", ""),
                    "thumb": thumbs[pg] if pg < len(thumbs) else "", "terms": terms,
                    "snippet": make_snippet(texts.get((fid, pg), ""), terms, 150), "score": round(s, 3)})
        if len(out) >= 4:
            break
    return {"results": lock_results(data, out, x_reader, authorization)}


class ReaderIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=5, max_length=200)
    organisation: str = Field("", max_length=160)
    industry: str = Field("", max_length=60)
    industries: List[str] = Field(default_factory=list, max_length=6)
    interests: List[str] = Field(default_factory=list, max_length=12)
    describes: Optional[Literal["one", "group", "adviser"]] = None
    newsletter: bool = False
    website: str = Field("", max_length=200)  # honeypot


@api.post("/public/libraries/{slug}/reader")
async def reader_signin(slug: str, body: ReaderIn, request: Request):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if body.website:
        raise HTTPException(status_code=400, detail="Please try again")
    if await over_limit(f"reader:{client_ip(request)}", 10, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0})
    doc = {"name": body.name.strip(), "reader": True, "updated_at": now_iso()}
    if body.organisation.strip():
        doc["organisation"] = body.organisation.strip()
    inds = personal.clean_industries(body.industries or [body.industry])
    if inds:
        doc["industry"], doc["industries"] = inds[0], inds
    if body.describes:
        doc["describes"] = body.describes
    if body.newsletter:
        doc["newsletter"] = True
        if prev and prev.get("status") == "unsubscribed":
            doc["status"] = "new"
    insert = {"id": uuid.uuid4().hex[:12], "owner_hash": lib["owner_hash"], "created_at": now_iso(), "source": "archive", "reader_since": now_iso()}
    if not prev:
        insert["status"] = "new"
        if not body.newsletter:
            insert["newsletter"] = False
    shown_name = (prev or {}).get("name") or doc["name"]
    keep_known(prev, doc, ("name", "organisation", "industry", "industries", "describes"))
    upd = {"$set": doc, "$setOnInsert": insert}
    interests = list(dict.fromkeys(personal.clean_topic(i) for i in body.interests if i.strip()))
    if interests and not prev:  # someone else's chosen topics are theirs to change
        upd["$addToSet"] = {"interests": {"$each": interests}}
    await db.subscribers.update_one({"library_id": lib["id"], "email": email}, upd, upsert=True)
    sub = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "id": 1})
    own = not prev and not await lead_waiting(lib, email)
    return {"token": make_reader_token(sub["id"], lib["id"], own=own), "name": shown_name}


class RegisterIn(BaseModel):
    mode: Literal["join", "signin"] = "join"
    name: str = Field("", max_length=120)
    email: str = Field(min_length=5, max_length=200)
    password: str = Field(min_length=8, max_length=200)
    website: str = Field("", max_length=200)  # honeypot
    # optional, when registering from "Your own edition"
    organisation: str = Field("", max_length=160)
    industries: List[str] = Field(default_factory=list, max_length=6)
    interests: List[str] = Field(default_factory=list, max_length=12)
    describes: Optional[Literal["one", "group", "adviser"]] = None
    newsletter: bool = False
    code: str = Field("", max_length=40)  # an invitation, where the library is open by invitation


async def has_private(lid: str, sid: str) -> bool:
    """Saved pages, notes, comments or questions of their own: only the reader may claim the account."""
    return bool(await db.desk.find_one({"library_id": lid, "sid": sid}, {"_id": 1})
                or await db.comments.find_one({"library_id": lid, "sid": sid}, {"_id": 1})
                or await db.asks.find_one({"library_id": lid, "sid": sid}, {"_id": 1}))


def kept_for_them(sub: dict) -> bool:
    """A reader the firm set up for one person: invited personally, a leader, or a Prime client."""
    return bool(sub.get("personal") or sub.get("invited_at") or sub.get("invite_role") or sub.get("guest"))


@api.post("/public/libraries/{slug}/register")
async def reader_register(slug: str, body: RegisterIn, request: Request, authorization: Optional[str] = Header(None), x_reader: Optional[str] = Header(None)):
    """Registration in one step: name, email and a password the reader chooses. The password,
    not the inbox, is what opens their desk and lets them comment, on any device."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1, "invite_only": 1, "invite_since": 1, "invites": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if body.website:
        raise HTTPException(status_code=400, detail="Please try again")
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    ip = client_ip(request)
    # a whole office shares one address, so only failed tries count against it; each email has its own limit
    if await tries(f"register:{ip}") >= REGISTER_TRIES or await over_limit(f"register:{lib['id']}:{email}", 8, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0})
    if body.mode == "signin":
        if not prev or not prev.get("password_hash") or not await asyncio.to_thread(bcrypt.checkpw, body.password.encode(), prev["password_hash"].encode()):
            await failed_try(f"register:{ip}")
            raise HTTPException(status_code=401, detail="That email and password don't match. Check them, or register if you're new here.")
        await db.subscribers.update_one({"id": prev["id"]}, {"$set": {"reader": True, "updated_at": now_iso()}})
        return {"token": make_reader_token(prev["id"], lib["id"], own=True, via="password"), "name": prev.get("name") or "", "mode": "signin", "must_change": bool(prev.get("must_change"))}
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Please tell us your name")
    if prev and prev.get("password_hash"):
        raise HTTPException(status_code=409, detail="You're already registered with this email. Sign in with your password.")
    if await lead_waiting(lib, email):
        raise HTTPException(status_code=409, detail="Your place is ready. Please open the personal link you were sent and choose your password there.")
    rd = read_reader(x_reader)
    ses = session_of(rd, prev) if rd and rd.get("lib") == lib["id"] else None
    mine = bool(ses and ses["own"])
    if prev and not mine and await has_private(lib["id"], prev["id"]):
        # someone already keeps notes under this email on another device: only they can add a password
        raise HTTPException(status_code=409, detail="This email already has a desk. Open it on the device you used before, then add a password there.")
    if prev and not mine and kept_for_them(prev):
        # invited personally, or looked after by the team: typing the address never makes it someone else's.
        # Their own invitation code still works, and so does a session from their link.
        if not body.code.strip():
            raise HTTPException(status_code=409, detail="This email already has a place here. Open the personal link you were sent to choose your password, or ask us to set one up for you.")
        got = await find_invite(lib, body.code, email, ip, prev)
        if got["kind"] != "guest" or (got.get("for_email") or "").lower() != email:
            await failed_try(f"invite:{ip}")
            raise HTTPException(status_code=403, detail=await invite_text(lib))
    if not lib.get("invite_only") and await over_limit(f"join:{ip}", 60, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    inv = None
    if body.code.strip() or (lib.get("invite_only") and not invites.may_read(lib, prev, own=False) and not await is_colleague(lib, authorization)):
        inv = await find_invite(lib, body.code, email, ip, prev)
    pw = (await asyncio.to_thread(bcrypt.hashpw, body.password.encode(), bcrypt.gensalt())).decode()
    doc = {"name": name, "reader": True, "password_hash": pw, "updated_at": now_iso()}
    if body.organisation.strip():
        doc["organisation"] = body.organisation.strip()
    inds = personal.clean_industries(body.industries)
    if inds:
        doc["industry"], doc["industries"] = inds[0], inds
    if body.describes:
        doc["describes"] = body.describes
    insert = {"id": uuid.uuid4().hex[:12], "owner_hash": lib["owner_hash"], "created_at": now_iso(), "source": "register", "reader_since": now_iso()}
    if not prev:
        insert["status"] = "new"
    if body.newsletter:
        doc["newsletter"] = True
        if prev and prev.get("status") == "unsubscribed":
            doc["status"] = "new"
    elif not prev:
        insert["newsletter"] = False
    upd = {"$set": doc, "$setOnInsert": insert}
    interests = list(dict.fromkeys(personal.clean_topic(i) for i in body.interests if i.strip()))
    if interests:
        upd["$addToSet"] = {"interests": {"$each": interests}}
    sid = prev["id"] if prev else insert["id"]
    if inv:
        await claim_invite(inv, sid)
        doc.update(joined_by(inv))
        if inv["kind"] == "guest" and (inv.get("for_email") or "").lower() == email:
            doc.update(proven_now())  # their own personal code
    elif lib.get("invite_only"):
        doc["invited_at"] = now_iso()  # a colleague signed in to the dashboard, or already in
    try:
        await db.subscribers.update_one({"library_id": lib["id"], "email": email}, upd, upsert=True)
    except Exception:
        if inv:
            await db.invites.update_one({"id": inv["id"], "used_by": sid}, {"$set": {"used_by": None}})
        raise
    sub = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0})
    if inv:
        await give_codes(lib, sub, "joiner")
    return {"token": make_reader_token(sub["id"], lib["id"], own=True, via="invite" if doc.get("proven_from") else "password"), "name": name, "mode": "join"}


class PasswordIn(BaseModel):
    password: str = Field(min_length=8, max_length=200)


@api.put("/public/libraries/{slug}/password")
async def reader_password(slug: str, body: PasswordIn, x_reader: Optional[str] = Header(None)):
    """A reader whose desk is open on this device adds or changes the password that opens it elsewhere."""
    lib, sub = await desk_owner(slug, x_reader)
    doc = {"password_hash": bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(), "must_change": False, "updated_at": now_iso()}
    if sub.get("_strong") and not sub.get("proven_from"):
        doc.update(proven_now())  # chosen by the proven reader, it replaces any password from before
    await db.subscribers.update_one({"id": sub["id"]}, {"$set": doc})
    return {"ok": True}


# ---------------------------------------------------------------- the reader's own profile
# Only the reader's own token opens it, and it holds only what they chose plus the topics
# the page should put first for them. Staff see the fuller picture in the dashboard.
async def reader_of(slug: str, token: Optional[str]) -> tuple:
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "items": 1, "owner_hash": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    rd = read_reader(token)
    if not rd or rd.get("lib") != lib["id"]:
        raise HTTPException(status_code=401, detail="reader")
    sub = await db.subscribers.find_one({"library_id": lib["id"], "id": rd["sid"]}, {"_id": 0})
    ses = session_of(rd, sub)
    if not ses:
        raise HTTPException(status_code=401, detail="reader")
    sub["_own"], sub["_strong"] = ses["own"], ses["strong"]
    return lib, sub


async def learned_scores(lib: dict, sids: List[str]) -> Dict[str, Dict[str, float]]:
    """Topic scores per subscriber, from issues they read and questions they asked."""
    ids = [i["flipbook_id"] for i in lib.get("items", [])]
    tocs = {b["id"]: b.get("toc", []) async for b in db.flipbooks.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "toc": 1})}
    reads: Dict[str, list] = {}
    async for r in db.readlog.find({"sid": {"$in": sids}}, {"_id": 0, "sid": 1, "flipbook_id": 1, "pages": 1}):
        reads.setdefault(r["sid"], []).append(r)
    asks: Dict[str, list] = {}
    async for a in db.asks.find({"library_id": lib["id"], "sid": {"$in": sids}}, {"_id": 0, "sid": 1, "question": 1}):
        asks.setdefault(a["sid"], []).append(a["question"])
    return {sid: personal.learned(reads.get(sid, []), tocs, asks.get(sid, [])) for sid in sids}


def profile_view(sub: dict, score: Dict[str, float]) -> dict:
    chosen = sub.get("interests", []) or []
    inds = personal.industries_of(sub)
    return {"name": sub.get("name", ""), "industry": inds[0] if inds else "", "industries": inds, "interests": chosen,
            "words": sub.get("watch_words", []) or [],
            "also": personal.top_learned(score, chosen) if sub.get("_own", True) else [],
            "own": sub.get("_own", True), "describes": describes_of(sub),
            "edition": "personal" if sub.get("personal") and sub.get("_strong") else "basic",
            **({"designation": sub.get("designation", ""), "organisation": sub.get("organisation", ""), "show_company": bool(sub.get("show_company")),
                "email": sub.get("email", ""), "newsletter": bool(sub.get("newsletter")) and sub.get("status") != "unsubscribed"} if sub.get("_own", True) else {}),
            "has_password": bool(sub.get("password_hash")) and sub.get("_own", True),
            "must_change": bool(sub.get("must_change")) and sub.get("_own", True)}


def reader_group(sub: dict) -> str:
    """The reader's group, for the team's Readers list: leader (the leadership group), prime (a Prime client),
    colleague (an SDUer) or client (every other reader, shown as Standard). The most particular wins."""
    ours = is_ours(sub.get("email", "")) and not sub.get("guest")
    if ours and sub.get("invite_role") == "leader":
        return "leader"
    if sub.get("personal"):
        return "prime"
    return "colleague" if ours else "client"


def reader_look(sub: dict) -> str:
    """How a reader's own profile looks: one of four, the most particular first. Told only to the
    reader signed in themselves, so an emailed link that gets forwarded gives nothing away."""
    if not sub.get("_own"):
        return "reader"
    if sub.get("personal") and not sub.get("_strong"):
        sub = hide_prime(sub)  # Prime shows only to a reader who signed in or came by their own link
    return {"leader": "leader", "prime": "personal", "colleague": "colleague"}.get(reader_group(sub), "reader")


async def own_profile(lib: dict, sub: dict) -> dict:
    """What the reader's own page shows: their profile, their look and their badges."""
    score = (await learned_scores(lib, [sub["id"]])).get(sub["id"], {})
    mine = (await reader_badges(lib["id"], [sub["id"]])).get(sub["id"], []) if sub["_own"] else []
    look = reader_look(sub)
    return {**profile_view(sub, score), "badges": mine, "look": look,
            **({"since": sub.get("invited_at") or sub.get("created_at", "")} if look == "leader" else {})}


@api.get("/public/libraries/{slug}/me")
async def reader_me(slug: str, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    return await own_profile(lib, sub)


# ---------------------------------------------------------------- my desk
# A reader's own saved pages, notes and Ask answers. Private to them: only a token they
# earned themselves opens it (signing up on this device, a link from a device that already
# had it, or an emailed sign-in link), and the firm's dashboard never shows it.
DESK_MAX = 500
HANDOFF_MIN = 20


def make_handoff(sid: str, lid: str, minutes: int, via: str = "inbox", iat: Optional[float] = None) -> str:
    """A one-time link. Mailed to the reader's address it proves the address; made on a device it
    carries that session's strength and start, never more."""
    exp = datetime.now(timezone.utc) + timedelta(minutes=minutes)
    return jwt.encode({"typ": "handoff", "sid": sid, "lib": lid, "jti": uuid.uuid4().hex, "exp": exp, "via": via,
                       **({"from": iat} if iat is not None else {})}, JWT_SECRET, algorithm="HS256")


async def desk_owner(slug: str, token: Optional[str]) -> tuple:
    lib, sub = await reader_of(slug, token)
    if not sub["_own"]:
        raise HTTPException(status_code=403, detail="desk_confirm")
    return lib, sub


def desk_view(d: dict) -> dict:
    return {k: d.get(k) for k in ("id", "kind", "flipbook_id", "page", "title", "note", "quote", "spot", "q", "a", "act", "sources", "created_at", "updated_at") if d.get(k) is not None}


class DeskIn(BaseModel):
    kind: Literal["page", "note", "answer", "highlight", "card"]
    quote: str = Field("", max_length=600)
    spot: Optional[int] = Field(None, ge=0, le=6000)  # the quote's first word on the page, as the same words may come twice
    flipbook_id: str = Field("", max_length=40)
    page: Optional[int] = Field(None, ge=0, le=5000)
    title: str = Field("", max_length=300)
    note: str = Field("", max_length=4000)
    q: str = Field("", max_length=600)
    a: str = Field("", max_length=4000)
    sources: List[Dict[str, object]] = Field(default_factory=list, max_length=12)
    act: str = Field("", max_length=400)


class DeskNote(BaseModel):
    note: str = Field("", max_length=4000)


@api.get("/public/libraries/{slug}/desk")
async def desk_list(slug: str, x_reader: Optional[str] = Header(None)):
    lib, sub = await desk_owner(slug, x_reader)
    rows = await db.desk.find({"sid": sub["id"], "library_id": lib["id"]}, {"_id": 0}).sort("updated_at", -1).to_list(DESK_MAX)
    return [desk_view(d) for d in rows]


@api.post("/public/libraries/{slug}/desk")
async def desk_add(slug: str, body: DeskIn, x_reader: Optional[str] = Header(None)):
    lib, sub = await desk_owner(slug, x_reader)
    quote = " ".join(body.quote.split())
    if body.kind in ("page", "note", "highlight", "card") and body.flipbook_id not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Not found")
    if body.kind == "highlight" and not quote:
        raise HTTPException(status_code=400, detail="Select some text to highlight")
    if body.kind == "card":
        # a card kept from the reader's space: once per card, keeping it again just refreshes it
        prev = await db.desk.find_one({"sid": sub["id"], "library_id": lib["id"], "kind": "card", "flipbook_id": body.flipbook_id, "title": body.title.strip()}, {"_id": 0})
        if prev:
            await db.desk.update_one({"id": prev["id"]}, {"$set": {"updated_at": now_iso()}})
            return desk_view({**prev, "updated_at": now_iso()})
    if body.kind in ("page", "note", "highlight"):
        # one saved page and one page note per page, one highlight per passage: saving again updates them
        prev = await db.desk.find_one({"sid": sub["id"], "library_id": lib["id"], "kind": body.kind, "flipbook_id": body.flipbook_id, "page": body.page,
                                       "quote": quote or {"$in": [None, ""]}}, {"_id": 0})
        if prev:
            upd = {"updated_at": now_iso(), "title": body.title.strip() or prev.get("title", "")}
            if body.kind == "note":
                upd["note"] = body.note.strip()
            await db.desk.update_one({"id": prev["id"]}, {"$set": upd})
            return desk_view({**prev, **upd})
    if await db.desk.count_documents({"sid": sub["id"], "library_id": lib["id"]}) >= DESK_MAX:
        raise HTTPException(status_code=400, detail="Your desk is full. Remove a few items to make room.")
    doc = {"id": uuid.uuid4().hex[:12], "sid": sub["id"], "library_id": lib["id"], "kind": body.kind, "created_at": now_iso(), "updated_at": now_iso()}
    if body.kind in ("page", "note", "highlight"):
        doc.update({"flipbook_id": body.flipbook_id, "page": body.page, "title": body.title.strip()})
        if quote:
            doc.update({"quote": quote, "spot": body.spot})
    if body.kind == "note":
        doc["note"] = body.note.strip()
    if body.kind == "card":
        doc.update({"flipbook_id": body.flipbook_id, "page": body.page, "title": body.title.strip(), "a": body.a.strip(), "act": body.act.strip()})
    if body.kind == "answer":
        doc.update({"q": body.q.strip(), "a": body.a.strip(),
                    "sources": [{"flipbook_id": str(x.get("flipbook_id", ""))[:40], "page": int(x.get("page") or 0), "n": int(x.get("n") or 0)} for x in body.sources]})
    await db.desk.insert_one(doc)
    return desk_view(doc)


@api.put("/public/libraries/{slug}/desk/{did}")
async def desk_edit(slug: str, did: str, body: DeskNote, x_reader: Optional[str] = Header(None)):
    lib, sub = await desk_owner(slug, x_reader)
    res = await db.desk.update_one({"id": did, "sid": sub["id"], "library_id": lib["id"]}, {"$set": {"note": body.note.strip(), "updated_at": now_iso()}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Not found")
    return {"ok": True}


@api.delete("/public/libraries/{slug}/desk/{did}")
async def desk_remove(slug: str, did: str, x_reader: Optional[str] = Header(None)):
    lib, sub = await desk_owner(slug, x_reader)
    await db.desk.delete_one({"id": did, "sid": sub["id"], "library_id": lib["id"]})
    return {"ok": True}


@api.post("/public/libraries/{slug}/desk/device")
async def desk_device(slug: str, x_reader: Optional[str] = Header(None)):
    """A one-time link (valid 20 minutes) that opens this desk on another device."""
    lib, sub = await desk_owner(slug, x_reader)
    rd = read_reader(x_reader) or {}
    return {"k": make_handoff(sub["id"], lib["id"], HANDOFF_MIN, via=rd.get("via") or "form", iat=rd.get("iat") or 0), "minutes": HANDOFF_MIN}


class HandoffIn(BaseModel):
    k: str = Field(min_length=20, max_length=600)


@api.post("/public/libraries/{slug}/handoff")
async def desk_handoff(slug: str, body: HandoffIn):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    try:
        c = jwt.decode(body.k.strip(), JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=400, detail="This link has expired. Make a new one from your desk, or ask for a new sign-in email.")
    if c.get("typ") != "handoff" or c.get("lib") != lib["id"]:
        raise HTTPException(status_code=400, detail="This link has expired. Make a new one from your desk, or ask for a new sign-in email.")
    try:  # each link works once
        await db.handoffs.insert_one({"jti": c["jti"], "at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        raise HTTPException(status_code=400, detail="This link has already been used. Make a new one from your desk, or ask for a new sign-in email.")
    sub = await db.subscribers.find_one({"library_id": lib["id"], "id": c["sid"]}, {"_id": 0, "id": 1, "name": 1, "sessions_from": 1, "proven_from": 1})
    if not sub:
        raise HTTPException(status_code=400, detail="This link has expired.")
    via = c.get("via") or "form"
    if via == "inbox":  # it reached their mailbox: the address is theirs. A password someone chose before stays unproven.
        await db.subscribers.update_one({"id": sub["id"], "password_hash": {"$in": [None, ""]}, "proven_from": {"$in": [None, 0]}}, {"$set": proven_now()})
        return {"token": make_reader_token(sub["id"], lib["id"], own=True, via="inbox"), "name": sub.get("name", "")}
    # from their other device: no stronger, and no newer, than the session that made it
    if not session_of({"sid": sub["id"], "via": via, "iat": c.get("from") or 0}, sub):
        raise HTTPException(status_code=400, detail="This link has expired. Make a new one from your desk, or ask for a new sign-in email.")
    return {"token": make_reader_token(sub["id"], lib["id"], own=True, via=via, iat=c.get("from") or 0), "name": sub.get("name", "")}


class DeskEmailIn(BaseModel):
    email: str = Field(min_length=5, max_length=200)
    reset: bool = False  # "Forgot password": the link opens the desk and asks for a new password
    website: str = Field("", max_length=200)  # honeypot


@api.post("/public/libraries/{slug}/desk/email")
async def desk_email(slug: str, body: DeskEmailIn, request: Request):
    """A sign-in link by email, which proves the address is theirs. The answer is the same
    whether or not the address is known, so it can't be used to find out who reads."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "title": 1, "owner_hash": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if not mail_ready():
        raise HTTPException(status_code=503, detail="Sign-in by email isn't available yet.")
    if body.website:
        return {"ok": True}
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    if await over_limit(f"deskmail:{client_ip(request)}", 5, 3600) or await over_limit(f"deskmail:{email}", 3, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    sub = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "id": 1, "name": 1, "status": 1})
    if sub and sub.get("status") != "unsubscribed":
        k = make_handoff(sub["id"], lib["id"], 30)
        url = f"{FRONTEND_URL}/library/{slug}?k={k}" + ("&reset=1" if body.reset else "")
        brand = await get_brand(lib["owner_hash"]) or {}
        firm = brand.get("name") or lib["title"]
        first = (sub.get("name") or "").split(" ")[0]
        if body.reset:
            html = (f"<p>{html_escape('Hello ' + first + ',' if first else 'Hello,')}</p>"
                    f"<p>You asked to reset your password for the {html_escape(lib['title'])}. This link signs you in and lets you choose a new one:</p>"
                    f"<p><a href=\"{html_escape(url)}\">Choose a new password</a></p>"
                    f"<p>The link works once, for 30 minutes. If you didn't ask for it, you can ignore this email; your password stays the same.</p><p>{html_escape(firm)}</p>")
            text = f"Choose a new password for the {lib['title']}: {url}\nThe link works once, for 30 minutes. If you didn't ask for it, ignore this email.\n{firm}"
            await send_email(email, f"Reset your password for the {lib['title']}", html, text, sub.get("name", ""))
            return {"ok": True}
        html = (f"<p>{html_escape('Hello ' + first + ',' if first else 'Hello,')}</p>"
                f"<p>Here is your link to open your desk on the {html_escape(lib['title'])}: your saved pages, notes and answers.</p>"
                f"<p><a href=\"{html_escape(url)}\">Open my desk</a></p>"
                f"<p>The link works once, for 30 minutes. If you didn't ask for it, you can ignore this email.</p><p>{html_escape(firm)}</p>")
        text = f"Open your desk on the {lib['title']}: {url}\nThe link works once, for 30 minutes. If you didn't ask for it, ignore this email.\n{firm}"
        await send_email(email, f"Your desk on the {lib['title']}", html, text, sub.get("name", ""))
    return {"ok": True}


# ---------------------------------------------------------------- comments
# Shared remarks on a page or a passage. A reader picks who sees theirs: the SDU team, or
# everyone once a moderator approves it (a note for themselves alone lives on their desk).
# SDU staff, signed in to the dashboard on the same browser, comment for the whole team,
# for managers and partners only, or for every reader (approved by a moderator, or at once
# when they are one), or for themselves alone. They reply in threads, where a reply can be kept
# inside SDU ("internal": a note to a colleague that the reader never sees), and endorse
# each other's comments.
LEVELS = {"staff": 1, "manager": 2, "partner": 3}
LEVEL_NAMES = {"staff": "Team member", "manager": "Manager", "partner": "Senior leadership"}  # access, not a job title
OLD_LEVEL_TITLES = {"SDU team", "Manager", "Partner"}
AUDIENCES = {"reader": {"firm", "public"}, "staff": {"firm", "managers", "public", "mine"}}


def member_viewer(m: dict, name: str) -> dict:
    owner = m.get("role") == "owner"
    level = "partner" if owner else (m.get("level") if m.get("level") in LEVELS else "staff")
    return {"kind": "staff", "uid": m["user_id"], "name": name, "level": level, "moderator": owner or bool(m.get("moderator")), "owner": owner,
            "title": m.get("title", ""), "reader_data": sees_reader_data(m)}


async def viewer_of(lib: dict, x_reader: Optional[str], authorization: Optional[str]) -> dict:
    claims = read_token(authorization)
    if claims and ws_owner(claims.get("ws", "")) == lib["owner_hash"]:
        m = await db.members.find_one({"workspace_id": claims["ws"], "user_id": claims["uid"]}, {"_id": 0})
        u = await db.users.find_one({"id": claims["uid"]}, {"_id": 0, "name": 1})
        if m and u:
            return member_viewer(m, u["name"])
    rd = read_reader(x_reader)
    if rd and rd.get("lib") == lib["id"]:
        sub = await db.subscribers.find_one({"library_id": lib["id"], "id": rd["sid"]}, {"_id": 0, "id": 1, "name": 1, "designation": 1, "industry": 1, "organisation": 1, "show_company": 1, "sessions_from": 1, "proven_from": 1})
        ses = session_of(rd, sub)
        if ses:
            return {"kind": "reader", "sid": rd["sid"], "name": sub.get("name", ""), "own": ses["own"],
                    "designation": sub.get("designation", ""), "industry": sub.get("industry", ""),
                    "company": sub.get("organisation", "") if sub.get("show_company") else ""}
    return {"kind": "guest"}


def is_author(c: dict, v: dict) -> bool:
    return (v["kind"] == "reader" and v.get("own") and c.get("sid") == v.get("sid")) or (v["kind"] == "staff" and c.get("uid") == v.get("uid"))


def can_see(c: dict, v: dict, root: Optional[dict] = None) -> bool:
    if is_author(c, v):
        return True
    if c.get("status") == "rejected" or c["audience"] == "mine" or (c.get("internal") and v["kind"] != "staff"):
        return False
    if c.get("status") == "pending":
        return v["kind"] == "staff" and v.get("moderator")
    if c["audience"] == "public":
        return True
    if v["kind"] == "staff":
        return c["audience"] == "firm" or (c["audience"] == "managers" and LEVELS[v["level"]] >= 2)
    # a reader who shared something with the firm sees the firm's replies in that thread
    return bool(root and c["audience"] == "firm" and is_author(root, v))


def short_name(name: str) -> str:
    """'Rahul Mehta' -> 'Rahul M.': enough to recognise a peer, not enough to look someone up."""
    parts = (name or "").split()
    if not parts:
        return "A reader"
    return parts[0] if len(parts) == 1 else f"{parts[0]} {parts[-1][0].upper()}."


def reader_key(v: dict) -> str:
    return f"s:{v['uid']}" if v["kind"] == "staff" else f"r:{v.get('sid', '')}"


def comment_view(c: dict, v: dict, badges: Optional[Dict[str, List[str]]] = None) -> dict:
    out = {k: c.get(k) for k in ("id", "flipbook_id", "page", "quote", "spot", "body", "audience", "status", "parent", "author_name", "author_kind", "author_title", "created_at", "reel", "about")}
    if c.get("author_kind") == "reader":
        out["author_role"] = c.get("author_role", "")
        out["author_sector"] = c.get("author_sector", "")
        out["author_company"] = c.get("author_company", "")
        out["author_badges"] = (badges or {}).get(c.get("sid", ""), [])
        if v["kind"] != "staff" and not is_author(c, v):
            out["author_name"] = short_name(c.get("author_name", ""))
    else:
        out["author_badges"] = (badges or {}).get(c.get("uid", ""), [])
        if out.get("author_title") in OLD_LEVEL_TITLES:
            out["author_title"] = ""  # early comments carried an access level, not the person's designation
    out["internal"] = bool(c.get("internal"))
    out["mentions"] = [x["name"] for x in c.get("mentions", [])]
    out["helpful"] = len(c.get("helpful_by", []))
    out["helped"] = v["kind"] in ("staff", "reader") and reader_key(v) in c.get("helpful_by", [])
    out["endorsed_by"] = [e["name"] for e in c.get("endorsed_by", [])]
    out["endorsed"] = v["kind"] == "staff" and any(e["uid"] == v["uid"] for e in c.get("endorsed_by", []))
    out["mine"] = is_author(c, v)
    out["can_delete"] = out["mine"] or (v["kind"] == "staff" and v.get("moderator"))
    return out


def viewer_view(v: dict) -> dict:
    return {"kind": v["kind"], "name": v.get("name", ""), "level": v.get("level"), "moderator": bool(v.get("moderator")), "owner": bool(v.get("owner")),
            "can_post": v["kind"] == "staff" or (v["kind"] == "reader" and v.get("own")),
            "audiences": sorted(AUDIENCES.get(v["kind"], set()))}


async def comments_lib(slug: str) -> dict:
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "slug": 1, "items": 1, "owner_hash": 1, "title": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    return lib


@api.get("/public/libraries/{slug}/comments")
async def comments_list(slug: str, flipbook_id: str = "", reel: str = "", x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await comments_lib(slug)
    v = await viewer_of(lib, x_reader, authorization)
    rows = await db.comments.find({"library_id": lib["id"], **({"reel": reel} if reel else {"flipbook_id": flipbook_id, "reel": None})}, {"_id": 0}).sort("created_at", 1).to_list(2000)
    roots = {c["id"]: c for c in rows if not c.get("parent")}
    badges = {**await staff_badges(lib["id"]), **await reader_badges(lib["id"], list({c["sid"] for c in rows if c.get("sid")}))}
    out = [comment_view(c, v, badges) for c in rows if can_see(c, v, roots.get(c.get("parent")) if c.get("parent") else None)
           and (not c.get("parent") or (c["parent"] in roots and can_see(roots[c["parent"]], v)))]
    return {"viewer": viewer_view(v), "comments": out}


class CommentIn(BaseModel):
    flipbook_id: str = Field("", max_length=40)
    page: int = Field(0, ge=0, le=5000)
    reel: str = Field("", max_length=60)  # a comment on a Spots video belongs to the video, not to the issue it goes with
    about: str = Field("", max_length=300)  # the Spots card it was written on
    quote: str = Field("", max_length=600)
    spot: Optional[int] = Field(None, ge=0, le=6000)  # the quote's first word on the page, as the same words may come twice
    body: str = Field(min_length=1, max_length=2000)
    audience: Literal["firm", "managers", "public", "mine"] = "firm"
    internal: bool = False  # a colleague's reply that stays inside SDU
    parent: str = Field("", max_length=20)
    mentions: List[str] = Field(default_factory=list, max_length=10)  # keys from /mentions
    feature_ok: bool = False  # the reader agrees SDU may feature the question in an issue, with name and company


@api.post("/public/libraries/{slug}/comments")
async def comment_add(slug: str, body: CommentIn, background: BackgroundTasks, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await comments_lib(slug)
    v = await viewer_of(lib, x_reader, authorization)
    if v["kind"] == "guest":
        raise HTTPException(status_code=401, detail="reader")
    if v["kind"] == "reader" and not v["own"]:
        raise HTTPException(status_code=403, detail="desk_confirm")
    fid, reel, about = body.flipbook_id, body.reel, " ".join(body.about.split())
    if v["kind"] == "reader" and await over_limit(f"comment:{v['sid']}", 30, 3600):
        raise HTTPException(status_code=429, detail="Please wait a little before commenting again.")
    audience, page, quote, root = body.audience, body.page, " ".join(body.quote.split()), None
    if body.parent:
        root = await db.comments.find_one({"id": body.parent, "library_id": lib["id"]}, {"_id": 0})
        if not root or root.get("parent") or not can_see(root, v) or root.get("status") != "live" or root["audience"] == "mine":
            raise HTTPException(status_code=404, detail="That conversation isn't available.")
        audience, page, quote = root["audience"], root["page"], ""  # a reply is seen by the same people as the thread
        fid, reel, about = root["flipbook_id"], root.get("reel"), ""
    elif audience not in AUDIENCES[v["kind"]]:
        raise HTTPException(status_code=400, detail="Please choose who can see this comment.")
    elif reel:
        vid = await db.reels.find_one({"id": reel, "lid": lib["id"], "deleted": {"$ne": True}, "hidden": {"$ne": True}}, {"_id": 0, "flipbook_id": 1, "page": 1})
        if not vid:
            raise HTTPException(status_code=404, detail="Not found")
        fid, page, quote, about = vid.get("flipbook_id") or "", vid.get("page") or 0, "", ""
    elif fid not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Not found")
    # only a conversation a reader can see needs telling apart; the others are SDU's own already
    internal = bool(body.internal and root and v["kind"] == "staff" and (root["author_kind"] == "reader" or root["audience"] == "public"))
    status = "pending" if audience == "public" and not internal and not (v["kind"] == "staff" and v.get("moderator")) else "live"
    doc = {"id": uuid.uuid4().hex[:12], "library_id": lib["id"], "flipbook_id": fid, "page": page, "reel": reel or None, "about": about, "quote": quote, "spot": body.spot if quote else None,
           "body": body.body.strip(), "audience": audience, "status": status, "parent": body.parent or None,
           "author_kind": v["kind"], "author_name": v.get("name") or "A reader", "created_at": now_iso(), "endorsed_by": [], **({"internal": True} if internal else {})}
    if v["kind"] == "staff":
        doc.update({"uid": v["uid"], "author_title": v.get("title", "")})  # each colleague's own designation, never assumed
    else:
        doc.update({"sid": v["sid"], "author_role": v.get("designation", ""), "author_company": v.get("company", ""),
                    "author_sector": v.get("industry", "") if v.get("industry") in personal.INDUSTRIES and v.get("industry") != "Other" else "",
                    "feature_ok": bool(body.feature_ok) and not body.parent})
    if body.mentions:
        people = {p["key"]: p for p in await mentionable(lib, v, root, audience, internal)}
        tagged = {(p.get("uid"), p.get("sid")): {k: p[k] for k in ("name", "uid", "sid") if p.get(k)}
                  for p in (people.get(k) for k in body.mentions) if p and f"@{p['name']}" in doc["body"]}
        doc["mentions"] = list(tagged.values())
    await db.comments.insert_one(doc)
    if audience != "mine":
        background.add_task(notify_comment, lib, doc)
    return comment_view(doc, v)


# ---------------------------------------------------------------- tagging
# A colleague can tag any colleague who may see the comment, and the readers already in that
# conversation. A reader can tag only people already in the conversation, by the name shown
# there: nobody can look up who else reads the Communique. A note kept inside SDU can only tag
# colleagues, since the reader would never see it.
async def workspace_team(ws: str) -> List[dict]:
    ms = await db.members.find({"workspace_id": ws}, {"_id": 0}).to_list(500)
    names = {u["id"]: u["name"] async for u in db.users.find({"id": {"$in": [m["user_id"] for m in ms]}}, {"_id": 0, "id": 1, "name": 1})}
    return [{"m": m, "v": member_viewer(m, names[m["user_id"]])} for m in ms if m["user_id"] in names]


async def mentionable(lib: dict, v: dict, root: Optional[dict], audience: str, internal: bool = False) -> List[dict]:
    out, seen = [], set()
    if root and not internal:
        rows = [root] + await db.comments.find({"library_id": lib["id"], "parent": root["id"]}, {"_id": 0}).sort("created_at", 1).to_list(500)
        for c in rows:
            who = c.get("uid") or c.get("sid")
            if is_author(c, v) or who in seen or c.get("status") != "live" or not can_see(c, v, root) or (v["kind"] == "staff" and c["author_kind"] == "staff"):
                continue
            seen.add(who)
            reader = c["author_kind"] == "reader"
            name = c.get("author_name", "")
            out.append({"key": f"c:{c['id']}", "name": short_name(name) if reader and root["audience"] == "public" else name,
                        "title": c.get("author_role", "") if reader else c.get("author_title", ""), "team": not reader,
                        "uid": c.get("uid"), "sid": c.get("sid")})
    if v["kind"] == "staff":
        for p in await workspace_team(lib["owner_hash"][3:]):
            if p["v"]["uid"] != v["uid"] and (audience != "managers" or LEVELS[p["v"]["level"]] >= 2):
                out.append({"key": f"s:{p['v']['uid']}", "name": p["v"]["name"], "title": p["v"]["title"], "team": True, "uid": p["v"]["uid"], "sid": None})
    return [p for p in out if p["name"]]


@api.get("/public/libraries/{slug}/mentions")
async def mentions_list(slug: str, parent: str = "", audience: Literal["firm", "managers", "public"] = "firm", internal: bool = False,
                        x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await comments_lib(slug)
    v = await viewer_of(lib, x_reader, authorization)
    if v["kind"] == "guest" or (v["kind"] == "reader" and not v["own"]):
        return []
    root = await db.comments.find_one({"id": parent, "library_id": lib["id"], "parent": None}, {"_id": 0}) if parent else None
    if parent and (not root or not can_see(root, v)):
        return []
    return [{k: p[k] for k in ("key", "name", "title", "team")} for p in await mentionable(lib, v, root, root["audience"] if root else audience, internal)]


# ---------------------------------------------------------------- notifications
# Sent to browsers where the person switched them on: colleagues hear of readers' comments in
# their areas, team comments, tags and anything given to them; readers hear of SDU's replies.
class PushIn(BaseModel):
    endpoint: str = Field(max_length=1000)
    p256dh: str = Field(pattern=r"^[A-Za-z0-9_=-]{80,100}$")
    auth: str = Field(pattern=r"^[A-Za-z0-9_=-]{16,40}$")


class PushOff(BaseModel):
    endpoint: str = Field(max_length=1000)


async def push_save(body: PushIn, device: dict, person: dict) -> None:
    """One person per browser and role: whoever switched it on last."""
    if not push.allowed(body.endpoint):
        raise HTTPException(status_code=400, detail="This browser can't receive notifications.")
    await db.push_subs.delete_many({"endpoint": body.endpoint, **device})
    await db.push_subs.insert_one({"endpoint": body.endpoint, "keys": {"p256dh": body.p256dh, "auth": body.auth}, **device, **person, "created_at": now_iso()})
    old = await db.push_subs.find({**device, **person}, {"endpoint": 1}).sort("created_at", -1).skip(push.PER_PERSON).to_list(50)
    if old:
        await db.push_subs.delete_many({"_id": {"$in": [x["_id"] for x in old]}})


async def push_to(q: dict, title: str, body: str, url: str, tag: str) -> int:
    subs = await db.push_subs.find(q, {"_id": 0}).to_list(200)
    return await push.send(db, subs, {"title": title, "body": body, "url": url, "tag": tag}, FRONTEND_URL)


@api.get("/push/key")
async def push_key():
    return {"key": (await push.keys(db))["public"]}


@api.post("/team/push")
async def team_push_on(body: PushIn, background: BackgroundTasks, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    await push_save(body, {"kind": "team"}, {"ws": m["workspace_id"], "uid": user["id"]})
    background.add_task(push_to, {"kind": "team", "uid": user["id"], "endpoint": body.endpoint}, "Notifications are on",
                        "You'll hear on this device when someone comments" + (", asks for something, or the Communique reaches a milestone." if m.get("role") == "owner" else "."), "/", "welcome")
    return {"on": True}


@api.post("/team/push/status")
async def team_push_status(body: PushOff, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    return {"on": bool(await db.push_subs.find_one({"kind": "team", "uid": user["id"], "endpoint": body.endpoint}, {"_id": 1}))}


@api.post("/team/push/off")
async def team_push_off(body: PushOff, authorization: Optional[str] = Header(None)):
    user, m = await caller(authorization)
    await db.push_subs.delete_many({"kind": "team", "uid": user["id"], "endpoint": body.endpoint})
    return {"on": False}


@api.post("/public/libraries/{slug}/push")
async def reader_push_on(slug: str, body: PushIn, background: BackgroundTasks, x_reader: Optional[str] = Header(None)):
    lib, sub = await desk_owner(slug, x_reader)
    await push_save(body, {"kind": "reader", "library_id": lib["id"]}, {"sid": sub["id"]})
    background.add_task(push_to, {"kind": "reader", "sid": sub["id"], "endpoint": body.endpoint}, "Notifications are on",
                        "We'll let you know here when SDU replies to you.", f"/library/{slug}", "welcome")
    return {"on": True}


@api.post("/public/libraries/{slug}/push/status")
async def reader_push_status(slug: str, body: PushOff, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    return {"on": bool(await db.push_subs.find_one({"kind": "reader", "sid": sub["id"], "endpoint": body.endpoint}, {"_id": 1}))}


@api.post("/public/libraries/{slug}/push/off")
async def reader_push_off(slug: str, body: PushOff, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    await db.push_subs.delete_many({"kind": "reader", "sid": sub["id"], "endpoint": body.endpoint})
    return {"on": False}


async def notify_comment(lib: dict, c: dict, approved: bool = False) -> None:
    """Tells the people a new comment concerns. A comment waiting for approval goes to the
    moderators first, and to everyone else once it is approved. When a colleague tags someone,
    only the people tagged are told, and the reader being answered."""
    root = await db.comments.find_one({"id": c["parent"]}, {"_id": 0}) if c.get("parent") else c
    if not root:
        return
    reader = c["author_kind"] == "reader"
    who = c.get("author_name") or "A reader"
    text = " ".join(c["body"].split())
    part = c.get("about") or c.get("quote", "")
    if part and not c.get("parent"):
        text = f"On {part if len(part) <= 60 else part[:59].rstrip() + '…'}: {text}"
    text = text if len(text) <= 180 else text[:179].rstrip() + "…"
    tagged = {x.get("uid") for x in c.get("mentions", []) if x.get("uid")}
    named_only = not reader and bool(c.get("mentions"))
    owner = (root.get("assigned") or {}).get("uid")
    book = await db.flipbooks.find_one({"id": c["flipbook_id"]}, {"_id": 0, "toc": 1}) or {}
    area = (section_at(book.get("toc", []), c.get("page", 0))[0] or "").lower()
    talking = {root.get("uid")} | {x.get("uid") async for x in db.comments.find({"parent": root["id"], "author_kind": "staff"}, {"_id": 0, "uid": 1})}
    direct, general = {}, {}
    for p in await workspace_team(lib["owner_hash"][3:]):
        m, v = p["m"], p["v"]
        uid = v["uid"]
        if uid == c.get("uid") or not can_see(c, v, root) or not can_see(root, v) or (approved and v["moderator"]):
            continue
        if c["status"] == "pending":
            direct[uid] = f"{who}'s comment needs your approval"
        elif uid in tagged:
            direct[uid] = f"{who} tagged you"
        elif named_only:
            continue
        elif uid == owner:
            direct[uid] = f"{who} replied on a comment you are answering"
        elif reader:
            title = f"{who} replied" if c.get("parent") else f"{who} asked SDU a question" if c["audience"] == "firm" else f"{who} commented"
            general[uid] = (title, {a.lower() for a in m.get("areas", [])})
        elif not c.get("parent") and c["audience"] != "public":
            general[uid] = (f"{who} commented for the team", {a.lower() for a in m.get("areas", [])})
        elif c.get("parent") and uid in talking:
            direct[uid] = f"{who} replied"
    match = {u: t for u, (t, areas) in general.items() if not areas or not area or area in areas}
    if general and not match and not direct:
        match = {u: t for u, (t, _) in general.items()}  # nobody looks after this area: better everyone than no one
    url = team_url(lib["slug"], root)
    for uid, title in {**match, **direct}.items():
        await push_to({"kind": "team", "ws": lib["owner_hash"][3:], "uid": uid}, title, text, url, c["id"])
    if c["status"] != "live" or c.get("internal"):
        return
    sids = {x["sid"]: "tagged you" for x in c.get("mentions", []) if x.get("sid")}
    if not reader and c.get("parent") and root.get("sid"):
        sids[root["sid"]] = "replied to your comment"
    name = short_name(who) if reader else f"{who}, SDU,"
    page = talk_url(lib["slug"], c)
    for sid, did in sids.items():
        if sid != c.get("sid"):
            await push_to({"kind": "reader", "library_id": lib["id"], "sid": sid}, f"{name} {did}", text, page, c["id"])


# ---- what owners hear about besides comments: a reader asking for the firm's credentials or a
# conversation, someone asking for a login, and milestones. Kept for the bell, sent to devices.
async def tell(ws: str, to: List[str], kind: str, ref: str, title: str, body: str, url: str, library_id: str = "") -> bool:
    """The same request sent again within a day is not announced twice."""
    since = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    if not to or await db.notices.find_one({"ws": ws, "kind": kind, "ref": ref, "at": {"$gte": since}}, {"_id": 1}):
        return False
    n = {"id": uuid.uuid4().hex[:12], "ws": ws, "to": to, "kind": kind, "ref": ref, "library_id": library_id, "title": title[:200], "body": body[:300], "url": url, "at": now_iso()}
    await db.notices.insert_one(dict(n))
    await push_to({"kind": "team", "ws": ws, "uid": {"$in": to}}, n["title"], n["body"][:180], url, n["id"])
    return True


async def owners_of(ws: str) -> List[str]:
    return [x["user_id"] async for x in db.members.find({"workspace_id": ws, "role": "owner"}, {"_id": 0, "user_id": 1})]


async def tell_request(lib: dict, sid: str, kind: str) -> None:
    sub = await db.subscribers.find_one({"id": sid}, {"_id": 0, "name": 1, "organisation": 1, "email": 1, "message": 1})
    if not sub:
        return
    firm = firm_short((await get_brand(lib["owner_hash"]) or {}).get("name", ""))
    title = f"{sub['name']} asked for {firm + chr(39) + 's' if firm else 'your'} credentials" if kind == "credentials" else f"{sub['name']} asked to talk to {firm or 'you'}"
    facts = " · ".join(x for x in (sub.get("organisation"), sub.get("email"), sub.get("message") if kind == "talk" else "") if x)
    ws = lib["owner_hash"][3:]
    await tell(ws, await owners_of(ws), kind, sid, title, f"{facts}. Nothing has been sent to them yet.", f"/libraries/{lib['id']}?tab=readers&who=talk", lib["id"])


async def tell_access(rid: str, name: str, body: str) -> None:
    """Requests for a login are for the whole site, so they go to the accounts that can open them."""
    uids = [u["id"] async for u in db.users.find({"email": {"$in": list(DEMO_ACCOUNTS)}}, {"_id": 0, "id": 1})]
    async for m in db.members.find({"user_id": {"$in": uids}}, {"_id": 0, "workspace_id": 1, "user_id": 1}):
        await tell(m["workspace_id"], [m["user_id"]], "access", rid, f"{name} asked for a login", body, "/#access-requests")


async def notices_for(user: dict, m: dict, seen: str) -> List[dict]:
    kinds = (["credentials", "talk", "milestone", "invite", "ask"] if m.get("role") == "owner" else []) + (["access"] if user["email"] in DEMO_ACCOUNTS else [])
    if await works_prime(m) or await sees_prime(m):
        kinds += ["prime", "prime-late", "prime-check"]
    if not kinds:
        return []
    since = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    rows = await db.notices.find({"ws": m["workspace_id"], "to": user["id"], "kind": {"$in": kinds}, "at": {"$gte": since}},
                                 {"_id": 0, "id": 1, "kind": 1, "title": 1, "body": 1, "url": 1, "at": 1}).sort("at", -1).to_list(10)
    return [{**x, "new": x["at"] > seen} for x in rows]


async def check_milestones(lib: dict) -> List[str]:
    """Records what the library has newly reached and tells its owners once, in one message.
    The first look at a library only takes note of where it already stands."""
    lid = lib["id"]
    meta = {i["flipbook_id"]: i for i in lib.get("items", [])}
    books = {b["id"]: max(1, int(b.get("page_count") or 1)) async for b in db.flipbooks.find({"id": {"$in": list(meta)}}, {"_id": 0, "id": 1, "page_count": 1})}
    vis: Dict[str, list] = {}
    async for v in db.visitors.find({"flipbook_id": {"$in": list(meta)}}, {"_id": 0, "flipbook_id": 1, "visitor": 1, "pages": 1}):
        vis.setdefault(v["flipbook_id"], []).append(v)
    monthly = [{"flipbook_id": f, "label": issue_name(i), "readers": len(vis.get(f, [])),
                "finished": sum(1 for v in vis.get(f, []) if len(v.get("pages", [])) / books.get(f, 1) >= 0.8)}
               for f, i in sorted(meta.items(), key=lambda x: x[1].get("date", ""), reverse=True) if shelf_of(i) == "monthly"]
    facts = milestones.facts(vis, await db.subscribers.count_documents({"library_id": lid, "password_hash": {"$exists": True}}),
                             await db.asks.count_documents({"library_id": lid}), monthly)
    known = {x["key"] async for x in db.milestones.find({"library_id": lid}, {"_id": 0, "key": 1})}
    fresh = [x for x in milestones.reached(facts) if x["key"] not in known]
    for x in fresh:
        await db.milestones.update_one({"library_id": lid, "key": x["key"]}, {"$set": {"title": x["title"], "at": now_iso()}}, upsert=True)
    first = not lib.get("milestones_from")
    if first:
        await db.libraries.update_one({"id": lid}, {"$set": {"milestones_from": now_iso()}})
    news = [x["title"] for x in fresh if x["top"]]
    if first or not news:
        return []
    ws = lib["owner_hash"][3:]
    await tell(ws, await owners_of(ws), "milestone", fresh[-1]["key"], news[0], " · ".join(news[1:]) or f"See how {lib['title']} is doing.", f"/libraries/{lid}?tab=stats", lid)
    return news


async def milestone_loop() -> None:
    """Looks once an hour, between 9 in the morning and 8 in the evening in India."""
    await asyncio.sleep(120)
    while True:
        if 9 <= (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).hour < 20:
            async for lib in db.libraries.find({"is_deleted": False}, {"_id": 0, "id": 1, "title": 1, "items": 1, "owner_hash": 1, "milestones_from": 1}):
                try:
                    await check_milestones(lib)
                except Exception as e:
                    logger.warning("Milestones of %s not checked: %s", lib["id"], e)
                try:
                    await check_prime(lib)
                except Exception as e:
                    logger.warning("Prime reminders of %s not sent: %s", lib["id"], e)
        await asyncio.sleep(3600)


async def comment_for(slug: str, cid: str, x_reader, authorization) -> tuple:
    lib = await comments_lib(slug)
    v = await viewer_of(lib, x_reader, authorization)
    c = await db.comments.find_one({"id": cid, "library_id": lib["id"]}, {"_id": 0})
    root = await db.comments.find_one({"id": c["parent"]}, {"_id": 0}) if c and c.get("parent") else None
    if not c or not can_see(c, v, root):
        raise HTTPException(status_code=404, detail="Not found")
    return lib, v, c


@api.post("/public/libraries/{slug}/comments/{cid}/endorse")
async def comment_endorse(slug: str, cid: str, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib, v, c = await comment_for(slug, cid, x_reader, authorization)
    if v["kind"] != "staff" or c.get("status") != "live":
        raise HTTPException(status_code=403, detail="Only the SDU team can endorse comments.")
    if any(e["uid"] == v["uid"] for e in c.get("endorsed_by", [])):
        await db.comments.update_one({"id": cid}, {"$pull": {"endorsed_by": {"uid": v["uid"]}}})
    else:
        await db.comments.update_one({"id": cid}, {"$push": {"endorsed_by": {"uid": v["uid"], "name": v["name"]}}})
    return comment_view(await db.comments.find_one({"id": cid}, {"_id": 0}), v)


@api.post("/public/libraries/{slug}/comments/{cid}/helpful")
async def comment_helpful(slug: str, cid: str, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    """A positive reaction only. Readers who are signed in and the SDU team can mark a comment helpful."""
    lib, v, c = await comment_for(slug, cid, x_reader, authorization)
    if v["kind"] == "guest" or (v["kind"] == "reader" and not v["own"]):
        raise HTTPException(status_code=401, detail="reader")
    if c.get("status") != "live" or is_author(c, v):
        raise HTTPException(status_code=400, detail="Not available")
    k = reader_key(v)
    op = "$pull" if k in c.get("helpful_by", []) else "$addToSet"
    await db.comments.update_one({"id": cid}, {op: {"helpful_by": k}})
    return comment_view(await db.comments.find_one({"id": cid}, {"_id": 0}), v, await staff_badges(lib["id"]))


BADGE_MIN = 3


async def staff_stats(lid: str, days: int = 30) -> Dict[str, dict]:
    """Per SDU colleague, over the last `days`: answers given to readers (replies in a reader's
    thread, or posts for all readers), "helpful" marks received, and colleagues' endorsements."""
    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    rows = await db.comments.find({"library_id": lid, "author_kind": "staff", "audience": {"$ne": "mine"}, "internal": {"$ne": True}, "status": "live", "created_at": {"$gte": since}}, {"_id": 0}).to_list(5000)
    parents = {c["parent"] for c in rows if c.get("parent")}
    reader_roots = {r["id"] async for r in db.comments.find({"id": {"$in": list(parents)}, "author_kind": "reader"}, {"_id": 0, "id": 1})}
    st: Dict[str, dict] = {}
    for c in rows:
        x = st.setdefault(c["uid"], {"uid": c["uid"], "name": c.get("author_name", ""), "title": "" if c.get("author_title") in OLD_LEVEL_TITLES else c.get("author_title", ""), "answers": 0, "helpful": 0, "endorsed": 0, "posts": 0})
        x["posts"] += 1
        if c.get("parent") in reader_roots or (not c.get("parent") and c.get("audience") == "public"):
            x["answers"] += 1
        x["helpful"] += len([h for h in c.get("helpful_by", []) if h.startswith("r:")])
        x["endorsed"] += len(c.get("endorsed_by", []))
    return st


async def staff_badges(lid: str) -> Dict[str, List[str]]:
    st = list((await staff_stats(lid)).values())
    out: Dict[str, List[str]] = {}
    for key, badge in (("helpful", "Most helpful this month"), ("answers", "Top contributor this month")):
        best = max((x[key] for x in st), default=0)
        if best >= BADGE_MIN:
            for x in st:
                if x[key] == best:
                    out.setdefault(x["uid"], []).append(badge)
    return out


@api.delete("/public/libraries/{slug}/comments/{cid}")
async def comment_delete(slug: str, cid: str, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib, v, c = await comment_for(slug, cid, x_reader, authorization)
    if not (is_author(c, v) or (v["kind"] == "staff" and v.get("moderator"))):
        raise HTTPException(status_code=403, detail="Not allowed")
    await db.comments.delete_many({"library_id": lib["id"], "$or": [{"id": cid}, {"parent": cid}]})
    return {"ok": True}


async def staff_viewer(lid: str, authorization: Optional[str]) -> tuple:
    lib = await db.libraries.find_one({"id": lid, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    v = await viewer_of(lib, None, authorization)
    if v["kind"] != "staff":
        raise HTTPException(status_code=404, detail="Library not found")
    return lib, v


async def places(lib: dict) -> tuple:
    """Names for where comments were written: issues by id, and videos by id (removed ones too)."""
    return ({i["flipbook_id"]: issue_name(i) for i in lib.get("items", [])},
            {r["id"]: r.get("title", "") async for r in db.reels.find({"lid": lib["id"]}, {"_id": 0, "id": 1, "title": 1})})


def place_of(c: dict, issues: Dict[str, str], videos: Dict[str, str]) -> str:
    if c.get("reel"):
        return f"Video: {videos.get(c['reel'], 'removed')}"
    return f"{issues.get(c['flipbook_id'], 'Removed issue')}, page {c.get('page', 0) + 1}"


def talk_url(slug: str, c: dict) -> str:
    """Opens the reader's site on the exact conversation a comment belongs to."""
    cid = c.get("parent") or c["id"]
    if c.get("reel"):
        return f"/library/{slug}?view=spots&reel={c['reel']}&talk=1&c={cid}"
    return f"/library/{slug}?issue={c['flipbook_id']}&page={c.get('page', 0) + 1}&talk=1&c={cid}"


def team_url(slug: str, c: dict) -> str:
    """The same, for a colleague: asks them to sign in first when they aren't."""
    return talk_url(slug, c) + "&team=1"


def thread_state(root: dict, replies: List[dict], v: dict) -> str:
    """approve: a moderator has to look at something; waiting: a reader wrote last; answered;
    done: marked as needing nothing more; team: colleagues talking among themselves. A note kept
    inside SDU doesn't answer the reader."""
    rows = [root] + replies
    if v["moderator"] and any(c["status"] == "pending" for c in rows):
        return "approve"
    asked = max((c["created_at"] for c in rows if c["author_kind"] == "reader" and c["status"] == "live"), default="")
    told = max((c["created_at"] for c in rows if c["author_kind"] == "staff" and c["status"] == "live" and not c.get("internal")), default="")
    if (root.get("closed") or {}).get("at", "") > max(asked, told):
        return "done"
    if asked > told:
        return "waiting"
    return "team" if root["author_kind"] == "staff" and root["audience"] != "public" else "answered"


async def comment_threads(lib: dict, v: dict) -> List[dict]:
    """Every conversation in a library that this colleague may see, latest first."""
    rows = await db.comments.find({"library_id": lib["id"]}, {"_id": 0}).sort("created_at", 1).to_list(20000)
    kids: Dict[str, list] = {}
    for c in rows:
        if c.get("parent"):
            kids.setdefault(c["parent"], []).append(c)
    issues, videos = await places(lib)
    tocs = {b["id"]: b.get("toc", []) async for b in db.flipbooks.find({"id": {"$in": list({c["flipbook_id"] for c in rows})}}, {"_id": 0, "id": 1, "toc": 1})}
    out = []
    for r in rows:
        if r.get("parent") or r["status"] == "rejected" or r["audience"] == "mine" or not can_see(r, v):
            continue
        replies = [c for c in kids.get(r["id"], []) if c["status"] != "rejected" and can_see(c, v, r)]
        state = thread_state(r, replies, v)
        last = (replies or [r])[-1]
        said = max((c["created_at"] for c in [r] + replies if c.get("uid") == v["uid"]), default="")
        tagged = any(c["created_at"] > said and any(x.get("uid") == v["uid"] for x in c.get("mentions", [])) for c in [r] + replies)
        given = (r.get("assigned") or {}).get("uid") == v["uid"]
        area, topic = section_at(tocs.get(r["flipbook_id"], []), r.get("page", 0))
        out.append({"root": r, "replies": replies, "state": state, "last": last, "last_at": last["created_at"], "last_mine": is_author(last, v),
                    "for_me": state != "done" and (tagged or (given and state in ("waiting", "approve"))),
                    "assigned": r.get("assigned"), "closed": r.get("closed") if state == "done" else None,
                    "area": area, "topic": r.get("about") or ("" if r.get("reel") else topic), "place": place_of(r, issues, videos), "url": talk_url(lib["slug"], r)})
    out.sort(key=lambda t: t["last_at"], reverse=True)
    return out


@api.get("/libraries/{lid}/threads")
async def threads_dashboard(lid: str, authorization: Optional[str] = Header(None)):
    lib, v = await staff_viewer(lid, authorization)
    threads = await comment_threads(lib, v)
    team = [{"uid": p["v"]["uid"], "name": p["v"]["name"], "senior": LEVELS[p["v"]["level"]] >= 2} for p in await workspace_team(lib["owner_hash"][3:])]
    return {"viewer": viewer_view(v), "me": v["uid"], "team": sorted(team, key=lambda x: x["name"].lower()),
            "threads": [{"root": comment_view(t["root"], v), "replies": [comment_view(c, v) for c in t["replies"]],
                         **{k: t[k] for k in ("state", "for_me", "assigned", "closed", "area", "topic", "place", "url", "last_at")}} for t in threads[:500]]}


async def staff_thread(lid: str, cid: str, authorization: Optional[str]) -> tuple:
    lib, v = await staff_viewer(lid, authorization)
    c = await db.comments.find_one({"id": cid, "library_id": lid, "parent": None}, {"_id": 0})
    if not c or c["status"] == "rejected" or not can_see(c, v):
        raise HTTPException(status_code=404, detail="Not found")
    return lib, v, c


class AssignIn(BaseModel):
    uid: str = Field("", max_length=60)


@api.post("/libraries/{lid}/comments/{cid}/assign")
async def comment_assign(lid: str, cid: str, body: AssignIn, background: BackgroundTasks, authorization: Optional[str] = Header(None)):
    """Says who is answering. Empty clears it."""
    lib, v, c = await staff_thread(lid, cid, authorization)
    val = None
    if body.uid:
        p = next((x["v"] for x in await workspace_team(lib["owner_hash"][3:]) if x["v"]["uid"] == body.uid), None)
        if not p or not can_see(c, p):
            raise HTTPException(status_code=400, detail="That colleague can't see this comment.")
        val = {"uid": p["uid"], "name": p["name"], "by": v["name"], "at": now_iso()}
        if p["uid"] != v["uid"]:
            background.add_task(push_to, {"kind": "team", "ws": lib["owner_hash"][3:], "uid": p["uid"]}, f"{v['name']} asked you to answer a comment",
                                " ".join(c["body"].split())[:140], team_url(lib["slug"], c), cid)
    await db.comments.update_one({"id": cid}, {"$set": {"assigned": val}})
    return {"assigned": val}


class DoneIn(BaseModel):
    done: bool = True


@api.post("/libraries/{lid}/comments/{cid}/done")
async def comment_done(lid: str, cid: str, body: DoneIn, authorization: Optional[str] = Header(None)):
    """Nothing more to say here, e.g. a thank you. A new message from a reader opens it again."""
    lib, v, c = await staff_thread(lid, cid, authorization)
    await db.comments.update_one({"id": cid}, {"$set": {"closed": {"by": v["name"], "at": now_iso()} if body.done else None}})
    return {"ok": True}


@api.get("/libraries/{lid}/comments")
async def comments_dashboard(lid: str, authorization: Optional[str] = Header(None)):
    """For the SDU team: public comments waiting for approval (moderators), and what readers
    shared with the firm, newest first."""
    lib, v = await staff_viewer(lid, authorization)
    issues, videos = await places(lib)
    rows = await db.comments.find({"library_id": lid, "$or": [{"status": "pending"}, {"author_kind": "reader", "audience": "firm", "parent": None}]}, {"_id": 0}).sort("created_at", -1).to_list(500)
    pending = [{**comment_view(c, v), "label": place_of(c, issues, videos)} for c in rows if c["status"] == "pending"] if v["moderator"] else []
    shared = [{**comment_view(c, v), "label": place_of(c, issues, videos)} for c in rows if c["status"] == "live"]
    replied = {t["root"]["id"] for t in await comment_threads(lib, v) if t["state"] in ("answered", "done")}
    for x in shared:
        x["answered"] = x["id"] in replied
    # every reader who spoke up, with who they are: a warm lead for a partner to follow up
    roots = await db.comments.find({"library_id": lid, "author_kind": "reader", "parent": None, "status": {"$ne": "rejected"}}, {"_id": 0}).sort("created_at", -1).to_list(500)
    subs = {s["id"]: s async for s in db.subscribers.find({"library_id": lid, "id": {"$in": list({c["sid"] for c in roots})}},
                                                          {"_id": 0, "id": 1, "name": 1, "email": 1, "organisation": 1, "designation": 1, "industry": 1})}
    tocs = {f["id"]: personal.page_topics(f.get("toc") or []) async for f in db.flipbooks.find({"id": {"$in": list({c["flipbook_id"] for c in roots})}}, {"_id": 0, "id": 1, "toc": 1})}
    leads = []
    for c in (roots if v.get("reader_data") else []):  # who readers are: owner and managers only
        s = subs.get(c["sid"], {})
        topic = tocs.get(c["flipbook_id"], {}).get(c["page"]) or next(iter(personal.topics_in(c.get("quote", "") + " " + c["body"])), "")
        leads.append({"id": c["id"], "reel": c.get("reel"), "body": c["body"], "quote": c.get("quote", ""), "audience": c["audience"], "status": c["status"],
                      "flipbook_id": c["flipbook_id"], "page": c["page"], "label": place_of(c, issues, videos), "url": talk_url(lib["slug"], c), "created_at": c["created_at"],
                      "topic": topic, "name": s.get("name", c.get("author_name", "")), "email": s.get("email", ""), "organisation": s.get("organisation", ""),
                      "designation": s.get("designation", ""), "industry": s.get("industry", ""), "feature_ok": bool(c.get("feature_ok")),
                      "answered": c["id"] in replied, "helpful": len(c.get("helpful_by", [])), "followed_up": c.get("followed_up")})
    stats = await staff_stats(lid)
    badges = await staff_badges(lid)
    leaders = sorted(({**x, "badges": badges.get(x["uid"], [])} for x in stats.values()), key=lambda x: (-x["helpful"], -x["answers"], -x["endorsed"]))
    return {"viewer": viewer_view(v), "pending": pending, "shared": shared, "leads": leads, "leaders": leaders, "can_see_leads": bool(v.get("reader_data"))}


class FollowIn(BaseModel):
    done: bool = True


@api.post("/libraries/{lid}/comments/{cid}/followup")
async def comment_followup(lid: str, cid: str, body: FollowIn, authorization: Optional[str] = Header(None)):
    """Marks a reader's comment as followed up (a call or a note from a partner), so the team doesn't double up."""
    lib, v = await staff_viewer(lid, authorization)
    val = {"by": v["name"], "at": now_iso()} if body.done else None
    res = await db.comments.update_one({"id": cid, "library_id": lid, "author_kind": "reader"}, {"$set": {"followed_up": val}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Not found")
    return {"followed_up": val}


class ModerateIn(BaseModel):
    action: Literal["approve", "reject"]


@api.post("/libraries/{lid}/comments/{cid}/moderate")
async def comment_moderate(lid: str, cid: str, body: ModerateIn, background: BackgroundTasks, authorization: Optional[str] = Header(None)):
    lib, v = await staff_viewer(lid, authorization)
    if not v["moderator"]:
        raise HTTPException(status_code=403, detail="Only moderators can approve comments.")
    res = await db.comments.update_one({"id": cid, "library_id": lid, "status": "pending"},
                                       {"$set": {"status": "live" if body.action == "approve" else "rejected", "moderated_by": v["name"], "moderated_at": now_iso()}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="This comment was already handled.")
    if body.action == "approve":
        background.add_task(notify_comment, lib, await db.comments.find_one({"id": cid}, {"_id": 0}), True)
    return {"ok": True}


class ReaderPrefs(BaseModel):
    industry: Optional[str] = Field(None, max_length=60)
    industries: Optional[List[str]] = Field(None, max_length=6)
    interests: Optional[List[str]] = Field(None, max_length=12)
    designation: Optional[str] = Field(None, max_length=80)
    organisation: Optional[str] = Field(None, max_length=160)
    show_company: Optional[bool] = None
    name: Optional[str] = Field(None, max_length=120)
    newsletter: Optional[bool] = None
    describes: Optional[Literal["one", "group", "adviser"]] = None
    words: Optional[List[str]] = Field(None, max_length=12)


@api.put("/public/libraries/{slug}/me")
async def reader_prefs(slug: str, body: ReaderPrefs, x_reader: Optional[str] = Header(None)):
    lib, sub = await reader_of(slug, x_reader)
    if sub.get("password_hash") and not sub["_own"]:
        raise HTTPException(status_code=403, detail="desk_confirm")  # a registered reader's profile is changed only when signed in
    doc = {"updated_at": now_iso()}
    if body.industries is not None or body.industry is not None:
        inds = personal.clean_industries(body.industries if body.industries is not None else [body.industry])
        doc["industry"], doc["industries"] = (inds[0] if inds else ""), inds
    if body.interests is not None:
        doc["interests"] = list(dict.fromkeys(personal.clean_topic(i) for i in body.interests if i.strip()))
    if body.describes is not None:
        doc["describes"] = body.describes
    if body.words is not None:
        doc["watch_words"] = clean_words(body.words)
    ident = {k: v for k, v in (("designation", body.designation), ("organisation", body.organisation), ("show_company", body.show_company),
                                ("name", body.name), ("newsletter", body.newsletter)) if v is not None}
    if body.name is not None and not body.name.strip():
        raise HTTPException(status_code=400, detail="Please tell us your name")
    if body.newsletter and sub.get("status") == "unsubscribed":
        doc["status"] = "new"  # they asked for the issues again
    if ident and not sub["_own"]:
        raise HTTPException(status_code=403, detail="desk_confirm")  # only the reader themselves decides how they're shown
    doc.update({k: (" ".join(v.split()) if isinstance(v, str) else v) for k, v in ident.items()})
    await db.subscribers.update_one({"library_id": lib["id"], "id": sub["id"]}, {"$set": doc})
    sub.update(doc)
    return await own_profile(lib, sub)


@api.delete("/public/libraries/{slug}/me")
async def reader_forget(slug: str, x_reader: Optional[str] = Header(None)):
    """A reader deletes everything this library keeps about them: details, desk, comments,
    reading history and questions. Only their own token can do it, never a typed email."""
    lib, sub = await desk_owner(slug, x_reader)
    await erase_reader(lib["id"], sub["id"])
    return {"ok": True}


class LinkIn(BaseModel):
    e: str = Field(min_length=3, max_length=200)


@api.post("/public/libraries/{slug}/link")
async def reader_link(slug: str, body: LinkIn, request: Request):
    """The firm's issue email links here with the reader's address filled in by its mailing
    tool (?e=...), so the reader is recognised on any device without signing up again.
    Knowing an address is no proof of owning it, so this counts the same as typing it into
    the sign-up form: the reader is remembered and their chosen topics come first, but the
    topics their own reading has shown stay private to tokens they earned themselves.
    A tag the mailing tool didn't fill in, or anything that isn't an address, is ignored and
    the library simply opens as usual."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1, "invite_only": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    email = body.e.strip().lower()
    if not EMAIL_RE.match(email) or re.search(r"[|{}\[\]$%<>«»*]", email):
        return {"token": None}
    if await over_limit(f"link:{client_ip(request)}", 30, 3600):
        return {"token": None}
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "id": 1, "name": 1, "status": 1})
    if prev and prev.get("status") == "unsubscribed":
        return {"token": None}
    if prev:
        await db.subscribers.update_one({"id": prev["id"]}, {"$set": {"link_seen": now_iso()}})
        return {"token": make_reader_token(prev["id"], lib["id"], own=False, via="mail"), "name": prev.get("name", "")}
    if lib.get("invite_only"):
        return {"token": None}  # an address nobody has invited opens nothing
    # someone on the firm's own mailing list, opening a link from it for the first time.
    # Anyone can type an address into the link, so one network can add only a few new ones.
    if await over_limit(f"linknew:{client_ip(request)}", 5, 3600):
        return {"token": None}
    sid = uuid.uuid4().hex[:12]
    name = email.split("@")[0].replace(".", " ").replace("_", " ").title()
    try:
        await db.subscribers.insert_one({"id": sid, "library_id": lib["id"], "email": email, "name": name, "owner_hash": lib["owner_hash"],
                                         "created_at": now_iso(), "updated_at": now_iso(), "status": "added", "source": "email", "newsletter": True, "link_seen": now_iso()})
    except DuplicateKeyError:
        return {"token": None}
    return {"token": make_reader_token(sid, lib["id"], own=False, via="mail"), "name": ""}


@api.get("/public/libraries/{slug}/pdf/{fid}")
async def reader_pdf(slug: str, fid: str, t: str = ""):
    """The original PDF, for readers who have given their email."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib or fid not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Not found")
    rd = read_reader(t)
    if not rd or rd.get("lib") != lib["id"]:
        raise HTTPException(status_code=401, detail="archive_gate")
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0, "pdf_path": 1, "title": 1})
    if not fb or not fb.get("pdf_path"):
        raise HTTPException(status_code=404, detail="Not found")
    local = CACHE_DIR / hashlib.sha1(fb["pdf_path"].encode()).hexdigest()
    if not local.exists():
        await asyncio.to_thread(download_to, fb["pdf_path"], local)
    await db.readlog.update_one({"sid": rd["sid"], "flipbook_id": fid}, {"$inc": {"downloads": 1}, "$set": {"last": now_iso(), "library_id": lib["id"]}, "$setOnInsert": {"first": now_iso()}}, upsert=True)
    item = next((i for i in lib["items"] if i["flipbook_id"] == fid), {})
    name = re.sub(r"[^\w .&,()-]+", "", f"{lib['title']} - {issue_name(item) or fb.get('title', 'issue')}").strip()[:120] or "issue"
    return FileResponse(local, media_type="application/pdf", filename=f"{name}.pdf")


# ---------------------------------------------------------------- industry briefs
# Each update of an issue retold in under 60 words for one industry. Written once per issue
# and industry, the first time a reader in that industry opens the library, then served to
# all of them; staff can read, edit, hide or rewrite the cards from the dashboard.
LENS_JOBS: Dict[tuple, asyncio.Task] = {}
LENS_PER_DAY = 80  # fresh sets of cards a library can have written in a day


async def lens_write(lib: dict, fid: str, industry: str, sub: Optional[dict] = None) -> dict:
    """Write one set of cards: for an industry (or for advisers), shared by every reader in it,
    or, with sub, a personal edition written to that one reader."""
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0, "toc": 1}) or {}
    toc = fb.get("toc", [])
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == fid), {})
    pages = [{**p, "text": clean_page_text(p["text"])} async for p in db.pagetext.find({"flipbook_id": fid}, {"_id": 0}).sort("page", 1)]
    brand = await get_brand(lib["owner_hash"]) or {}
    firm = brand.get("name") or "the publisher"
    coll = db.lens_personal if sub else db.lens
    where = {"library_id": lib["id"], "flipbook_id": fid, **({"sid": sub["id"]} if sub else {"industry": industry})}
    start = {"status": "writing", "started_at": now_iso()}
    if sub:
        start.update({"month": now_iso()[:7], "who": reader_brief(sub)})
    await coll.update_one(where, {"$set": start}, upsert=True)
    try:
        reader = {**reader_brief(sub), "knows": (await material_for(lib["id"], sub, private=False))[:6000]} if sub else None
        out = await lens_mod.write_cards(pages, lens_mod.updates_of(toc), industry=industry, firm=firm, short=firm_short(firm) or firm,
                                         title=lib["title"], issue=issue_name(item), reader=reader)
        await coll.update_one(where, {"$set": {"status": "ready", "cards": out["cards"], "note": out.get("note", ""), "v": lens_mod.VERSION,
                                               "toc_hash": lens_mod.toc_hash(toc), "made_at": now_iso(), "error": ""}})
    except lens_mod.LensError as e:
        logger.warning("Cards for %s / %s failed: %s", fid, sub["id"] if sub else industry, e)
        await coll.update_one(where, {"$set": {"status": "failed", "error": str(e)[:300], "failed_at": now_iso()}})
    return await coll.find_one(where, {"_id": 0}) or {}


def lens_start(lib: dict, fid: str, industry: str, sub: Optional[dict] = None) -> None:
    k = (fid, sub["id"] if sub else industry)
    job = LENS_JOBS.get(k)
    if job and not job.done():
        return
    LENS_JOBS[k] = asyncio.create_task(lens_write(lib, fid, industry, sub))


def _ago(iso: str) -> float:
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds()
    except (TypeError, ValueError):
        return 1e9


def lens_key_ok(industry: str) -> bool:
    return industry == lens_mod.ADVISERS or (industry in personal.INDUSTRIES and industry != "Other")


async def lens_get(lib: dict, fid: str, industry: str, toc: list) -> dict:
    """The stored set for an issue and industry: {"status": "ready", "doc"} when it can be read,
    "preparing" while it is written (starting it if needed), or "off"."""
    doc = await db.lens.find_one({"library_id": lib["id"], "flipbook_id": fid, "industry": industry}, {"_id": 0}) or {}
    fresh = doc.get("cards") and doc.get("toc_hash") == lens_mod.toc_hash(toc) and doc.get("v") == lens_mod.VERSION
    if fresh and doc.get("status") != "writing":
        return {"status": "ready", "doc": doc}
    if doc.get("status") == "writing" and _ago(doc.get("started_at")) < 180:
        return {"status": "preparing", "doc": doc if fresh else None}
    if doc.get("status") == "failed" and _ago(doc.get("failed_at")) < 600:
        return {"status": "off"}
    if await over_limit(f"lens:{lib['id']}", LENS_PER_DAY, 86400):
        return {"status": "off"}
    lens_start(lib, fid, industry)
    return {"status": "preparing", "doc": None}


@api.get("/public/libraries/{slug}/lens")
async def lens_public(slug: str, industry: str, fid: Optional[str] = None, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if not lens_key_ok(industry):
        raise HTTPException(status_code=400, detail="Pick an industry from the list")
    pub = await public_fid_of(lib)
    fid = fid or pub
    if not fid or fid not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Issue not found")
    if fid != pub and await ai_shut(lib, fid, x_reader, authorization):
        raise HTTPException(status_code=401, detail="reader")
    plan = await workspace_plan(lib["owner_hash"])
    if not plan.get("ai_search") or not lens_mod.key():
        return {"status": "off", "industry": industry, "fid": fid, "cards": []}
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0, "toc": 1, "status": 1}) or {}
    if fb.get("status") != "ready" or not lens_mod.updates_of(fb.get("toc", [])):
        return {"status": "off", "industry": industry, "fid": fid, "cards": []}
    known = known_reader(lib, x_reader)
    got = await lens_get(lib, fid, industry, fb.get("toc", []))
    doc = got.get("doc") or {}
    if got["status"] == "off":
        return {"status": "off", "industry": industry, "fid": fid, "cards": []}
    return {"status": got["status"], "industry": industry, "fid": fid, "known": known, "note": doc.get("note", ""),
            "cards": lens_preview(lens_mod.for_readers(doc.get("cards") or []), known)}


# ---------------------------------------------------------------- the reader's own space
# One issue at a time, newest first: the cards written for this reader (their industries,
# advisers' cards by topic, or, where the firm switched it on, their personal edition), the
# firm's note and the updates set aside. Older issues keep only what still matters most, and
# each answer names the issue before it, so the space can carry on as far back as it goes.
# What the team and chosen readers see the personal touch called; frontend/src/lib/prime.js is its twin.
PRIME = "Prime"
PERSONAL_CAP = 25  # personal editions a library may have written in a month, unless the firm sets another


def reader_brief(sub: Optional[dict]) -> dict:
    if not sub:
        return {}
    return {"name": sub.get("name", ""), "organisation": sub.get("organisation", ""), "designation": sub.get("designation", ""),
            "industries": personal.industries_of(sub), "describes": sub.get("describes", "")}


def describes_of(sub: Optional[dict]) -> str:
    d = (sub or {}).get("describes", "")
    if d in ("one", "group", "adviser"):
        return d
    return "group" if len([i for i in personal.industries_of(sub or {}) if i != "Other"]) > 1 else "one"


async def personal_used(lid: str) -> int:
    return await db.lens_personal.count_documents({"library_id": lid, "month": now_iso()[:7]})


async def personal_get(lib: dict, fid: str, sub: dict, toc: list) -> Optional[dict]:
    """This reader's personal edition of an issue, or None when it can't be had (limit reached,
    writing failed): the basic edition is shown then."""
    where = {"library_id": lib["id"], "flipbook_id": fid, "sid": sub["id"]}
    doc = await db.lens_personal.find_one(where, {"_id": 0}) or {}
    fresh = (doc.get("cards") and doc.get("toc_hash") == lens_mod.toc_hash(toc) and doc.get("v") == lens_mod.VERSION
             and doc.get("who") == reader_brief(sub))
    if fresh and doc.get("status") != "writing":
        return {"status": "ready", "doc": doc}
    if doc.get("status") == "writing" and _ago(doc.get("started_at")) < 180:
        return {"status": "preparing"}
    if doc.get("status") == "failed" and _ago(doc.get("failed_at")) < 600:
        return None
    if doc.get("month") != now_iso()[:7] and await personal_used(lib["id"]) >= int(lib.get("personal_cap", PERSONAL_CAP)):
        return None
    if await over_limit(f"lens:{lib['id']}", LENS_PER_DAY, 86400):
        return None
    lens_start(lib, fid, "", sub)
    return {"status": "preparing"}


def monthly_order(lib: dict) -> List[str]:
    return [i["flipbook_id"] for i in sort_items(lib.get("items", [])) if shelf_of(i) == "monthly"]


def merge_sets(sets: List[tuple], tag: bool) -> List[dict]:
    """Several industries' cards for one reader: each update once, at its most relevant, and,
    for a group, marked with the part of the business it touches most."""
    rank = {"high": 0, "some": 1, "none": 2}
    best: Dict[int, dict] = {}
    for key, cards in sets:
        for c in cards:
            if c.get("hidden"):
                continue
            cur = best.get(c["idx"])
            if not cur or rank[c["relevance"]] < rank[cur["relevance"]]:
                best[c["idx"]] = {**c, "part": (key.split(" and ")[0].split(",")[0] if tag and c["relevance"] == "high" else "")}
    return sorted(best.values(), key=lambda c: c["idx"])


@api.get("/public/libraries/{slug}/space")
async def reader_space(slug: str, fid: Optional[str] = None, industry: Optional[str] = None, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    pub = await public_fid_of(lib)
    fid = fid or pub
    order = monthly_order(lib)
    if not fid or fid not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Issue not found")
    if fid != pub and await ai_shut(lib, fid, x_reader, authorization):
        raise HTTPException(status_code=401, detail="reader")
    nxt = order[order.index(fid) + 1] if fid in order and order.index(fid) + 1 < len(order) else None
    item = next(i for i in lib["items"] if i["flipbook_id"] == fid)
    base = {"fid": fid, "label": issue_name(item), "next": nxt, "latest": fid == pub}
    plan = await workspace_plan(lib["owner_hash"])
    fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False}, {"_id": 0, "toc": 1, "status": 1}) or {}
    toc = fb.get("toc", [])
    ai_off = not plan.get("ai_search") or not lens_mod.key() or fb.get("status") != "ready" or not lens_mod.updates_of(toc)
    rd = read_reader(x_reader)
    sub = await db.subscribers.find_one({"library_id": lib["id"], "id": rd["sid"]}, {"_id": 0}) if rd and rd.get("lib") == lib["id"] else None
    ses = session_of(rd, sub)
    if not ses:
        sub = None
    elif sub.get("personal") and not ses["strong"]:
        sub = hide_prime(sub)  # a typed or mailed address never opens what the team prepared for one person
    describes = describes_of(sub)
    if describes == "adviser":
        keys = [lens_mod.ADVISERS]
    else:
        keys = [i for i in personal.industries_of(sub or {}) if i != "Other"][:personal.MAX_INDUSTRIES]
        if not keys and industry and lens_key_ok(industry) and industry != lens_mod.ADVISERS:
            keys = [industry]
    # what the team prepared and approved for a Prime reader shows even before their industries are known
    team = {}
    if sub and sub.get("personal") and fid == pub:
        tn = await db.team_notes.find_one({"library_id": lib["id"], "flipbook_id": fid, "sid": sub["id"], "status": "published"}, {"_id": 0})
        if tn and tn.get("text"):
            team["team_note"] = {"text": tn["text"], "by": tn.get("by_name", ""), "title": tn.get("by_title", ""), "at": tn.get("published_at", "")}
        pp = await db.prepared.find_one({"library_id": lib["id"], "flipbook_id": fid, "sid": sub["id"], "status": "published"}, {"_id": 0})
        if pp and pp.get("points"):
            team["prepared"] = {"title": pp["title"], "intro": pp.get("intro", ""), "points": pp["points"], "by": pp.get("by_name", ""),
                                "title_of": pp.get("by_title", ""), "at": pp.get("published_at", "")}
    if ai_off:  # no cards this time, but an approved Prime piece still shows
        return {**base, **team, "status": "off", "cards": []}
    if not keys:
        return {**base, **team, "status": "pick", "cards": []}
    known = known_reader(lib, x_reader)
    out = {**base, "describes": describes, "keys": keys, "known": known, **team}
    if sub and sub.get("personal") and fid == pub:
        got = await personal_get(lib, fid, sub, toc)
        if got and got["status"] == "preparing":
            return {**out, "status": "preparing", "edition": "personal", "cards": []}
        if got:
            doc = got["doc"]
            cards = lens_mod.for_readers(doc["cards"], 14)
            return {**out, "status": "ready", "edition": "personal", "note": doc.get("note", ""), "aside": lens_mod.set_aside(doc["cards"]),
                    "cards": lens_preview(cards, known)}
    sets, waiting = [], False
    for k in keys:
        got = await lens_get(lib, fid, k, toc)
        if got["status"] == "ready":
            sets.append((k, got["doc"]))
        elif got["status"] == "preparing":
            waiting = True
    if not sets:
        return {**out, "status": "preparing" if waiting else "off", "edition": "basic", "cards": []}
    merged = merge_sets([(k, d["cards"]) for k, d in sets], tag=describes != "adviser" and len(keys) > 1)
    cards = lens_mod.for_readers(merged, 14)
    if fid != pub:  # an older issue: only what still matters most to them
        cards = [c for c in cards if c["relevance"] == "high"][:6]
    aside = lens_mod.set_aside(merged) if fid == pub else []
    return {**out, "status": "ready", "edition": "basic", "note": sets[0][1].get("note", "") if fid == pub else "", "aside": aside,
            "partial": waiting, "cards": lens_preview(cards, known)}


@api.get("/libraries/{lid}/items/{fid}/lens")
async def lens_staff(lid: str, fid: str, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    sets = await db.lens.find({"library_id": lid, "flipbook_id": fid}, {"_id": 0}).to_list(100)
    order = {n: i for i, n in enumerate(personal.INDUSTRIES)}
    sets.sort(key=lambda d: order.get(d.get("industry"), 99))
    return {"industries": [i for i in personal.INDUSTRIES if i != "Other"] + [lens_mod.ADVISERS], "sets": sets}


class LensMake(BaseModel):
    industry: str = Field(min_length=1, max_length=60)


@api.post("/libraries/{lid}/items/{fid}/lens/make")
async def lens_make(lid: str, fid: str, body: LensMake, ohash: str = Depends(require_owner)):
    lib = await owned_library(lid, ohash)
    if not lens_key_ok(body.industry):
        raise HTTPException(status_code=400, detail="Pick an industry from the list")
    if not any(i["flipbook_id"] == fid for i in lib.get("items", [])):
        raise HTTPException(status_code=404, detail="Issue not found")
    doc = await lens_write(lib, fid, body.industry)
    if doc.get("status") != "ready":
        raise HTTPException(status_code=503, detail=doc.get("error") or "The briefs couldn't be written just now. Please try again in a minute.")
    return doc


class LensCard(BaseModel):
    industry: str = Field("", max_length=60)
    idx: int = Field(ge=0, le=2000)
    headline: Optional[str] = Field(None, max_length=140)
    brief: Optional[str] = Field(None, max_length=600)
    act: Optional[str] = Field(None, max_length=300)
    hidden: Optional[bool] = None


def edit_card(card: dict, body: LensCard) -> None:
    if body.headline is not None and body.headline.strip():
        card["headline"], card["edited"] = " ".join(body.headline.split()), True
    if body.brief is not None and body.brief.strip():
        if len(body.brief.split()) > lens_mod.MAX_WORDS:
            raise HTTPException(status_code=400, detail=f"Keep it to {lens_mod.MAX_WORDS} words or fewer")
        card["brief"], card["edited"] = " ".join(body.brief.split()), True
    if body.act is not None:
        if len(body.act.split()) > lens_mod.MAX_ACT:
            raise HTTPException(status_code=400, detail=f"Keep \"What we'd do\" to {lens_mod.MAX_ACT} words or fewer")
        card["act"], card["edited"] = " ".join(body.act.split()), True
    if body.hidden is not None:
        card["hidden"] = body.hidden
    if card["relevance"] == "none" and body.hidden is False:
        card["relevance"] = "some"  # staff chose to show it


@api.put("/libraries/{lid}/items/{fid}/lens/card")
async def lens_card(lid: str, fid: str, body: LensCard, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    where = {"library_id": lid, "flipbook_id": fid, "industry": body.industry}
    doc = await db.lens.find_one(where, {"_id": 0})
    card = next((c for c in (doc or {}).get("cards", []) if c["idx"] == body.idx), None)
    if not card:
        raise HTTPException(status_code=404, detail="Card not found")
    edit_card(card, body)
    await db.lens.update_one(where, {"$set": {"cards": doc["cards"], "edited_at": now_iso()}})
    return await db.lens.find_one(where, {"_id": 0})


# ---------------------------------------------------------------- personal editions (staff)
# The firm decides, reader by reader, who gets cards written to them personally, and caps how
# many such editions can be written in a month. Staff can read, edit or hide any personal card.
class PersonalOn(BaseModel):
    on: bool


class PersonalCap(BaseModel):
    cap: int = Field(ge=0, le=5000)


@api.get("/libraries/{lid}/personal")
async def personal_status(lid: str, ohash: str = Depends(require_prime)):
    lib = await owned_library(lid, ohash)
    return {"cap": int(lib.get("personal_cap", PERSONAL_CAP)), "used": await personal_used(lid), "month": now_iso()[:7],
            "readers": await db.subscribers.count_documents({"library_id": lid, "personal": True})}


@api.put("/libraries/{lid}/personal")
async def personal_set_cap(lid: str, body: PersonalCap, ohash: str = Depends(require_prime)):
    await owned_library(lid, ohash)
    library_cache.clear()

    await db.libraries.update_one({"id": lid}, {"$set": {"personal_cap": body.cap}})
    return await personal_status(lid, ohash)


@api.put("/libraries/{lid}/subscribers/{sid}/personal")
async def personal_switch(lid: str, sid: str, body: PersonalOn, ohash: str = Depends(require_prime)):
    await owned_library(lid, ohash)
    res = await db.subscribers.update_one({"library_id": lid, "id": sid}, {"$set": {"personal": body.on, "updated_at": now_iso(), **(sessions_restart() if body.on else {})}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Subscriber not found")
    sub = await db.subscribers.find_one({"library_id": lid, "id": sid}, {"_id": 0, "proven_from": 1})
    # it shows only once they open a personal link from the team or a sign-in email, or use a password the team gave them
    return {"ok": True, "personal": body.on, "proven": bool(sub.get("proven_from"))}


@api.get("/libraries/{lid}/subscribers/{sid}/personal")
async def personal_sets(lid: str, sid: str, ohash: str = Depends(require_prime)):
    lib = await owned_library(lid, ohash)
    labels = {i["flipbook_id"]: issue_name(i) for i in lib.get("items", [])}
    sets = await db.lens_personal.find({"library_id": lid, "sid": sid}, {"_id": 0}).sort("made_at", -1).to_list(24)
    for x in sets:
        x["label"] = labels.get(x["flipbook_id"], "Removed issue")
    return {"sets": sets}


@api.put("/libraries/{lid}/subscribers/{sid}/personal/{fid}/card")
async def personal_card(lid: str, sid: str, fid: str, body: LensCard, ohash: str = Depends(require_prime)):
    await owned_library(lid, ohash)
    where = {"library_id": lid, "flipbook_id": fid, "sid": sid}
    doc = await db.lens_personal.find_one(where, {"_id": 0})
    card = next((c for c in (doc or {}).get("cards", []) if c["idx"] == body.idx), None)
    if not card:
        raise HTTPException(status_code=404, detail="Card not found")
    edit_card(card, body)
    await db.lens_personal.update_one(where, {"$set": {"cards": doc["cards"], "edited_at": now_iso()}})
    return await db.lens_personal.find_one(where, {"_id": 0})


# ---------------------------------------------------------------- before the next issue, and the team's notes
# What readers asked, commented on and read since the last issue, for the communique team to
# weigh before they write the next one. Counts and questions only: no reader's name or email,
# so every colleague can see it.
BRIEF_DAYS = 45


def ask_key(q: str) -> str:
    """The same question asked twice, whatever its capitals and spacing, counts as one."""
    return " ".join(q.lower().split())[:140]


async def brief_inputs(lib: dict) -> dict:
    lid = lib["id"]
    pub = await public_fid_of(lib)
    since = (datetime.now(timezone.utc) - timedelta(days=BRIEF_DAYS)).isoformat()
    asked: Dict[str, dict] = {}
    async for a in db.asks.find({"library_id": lid, "created_at": {"$gte": since}}, {"_id": 0, "question": 1, "covered": 1, "created_at": 1, "follow_up": 1}):
        if a.get("follow_up"):
            continue
        k = ask_key(a["question"])
        x = asked.setdefault(k, {"question": a["question"], "times": 0, "answered": True, "topic": next(iter(personal.topics_in(a["question"])), ""), "last": ""})
        x["times"] += 1
        x["answered"] = x["answered"] and a.get("covered") is not False
        x["last"] = max(x["last"], a.get("created_at", ""))
    questions = sorted(asked.values(), key=lambda q: (q["answered"], -q["times"], q["last"]))[:25]
    _, videos = await places({"id": lid})
    roots = await db.comments.find({"library_id": lid, "author_kind": "reader", "parent": None, "created_at": {"$gte": since},
                                    "status": {"$in": ["live", "pending"]}}, {"_id": 0, "id": 1, "flipbook_id": 1, "page": 1, "reel": 1, "about": 1, "body": 1, "created_at": 1}).sort("created_at", -1).to_list(200)
    answered = {c["parent"] async for c in db.comments.find({"parent": {"$in": [r["id"] for r in roots]}, "author_kind": "staff", "internal": {"$ne": True}}, {"_id": 0, "parent": 1})}
    tocs = {b["id"]: b.get("toc", []) async for b in db.flipbooks.find({"id": {"$in": list({r["flipbook_id"] for r in roots} | {pub} if pub else {r["flipbook_id"] for r in roots})}}, {"_id": 0, "id": 1, "toc": 1})}
    comments, areas = [], {}
    for r in roots:
        sec, title = section_at(tocs.get(r["flipbook_id"], []), r.get("page", 0))
        if r.get("reel"):
            sec, title = "Spots videos", videos.get(r["reel"], "")
        title = r.get("about") or title
        areas[sec or "Other"] = areas.get(sec or "Other", 0) + 1
        comments.append({"area": sec, "topic": title, "text": r["body"][:240], "answered": r["id"] in answered, "at": r["created_at"]})
    read_most = []
    if pub:
        st = await db.stats.find_one({"flipbook_id": pub}, {"_id": 0, "pages": 1}) or {}
        secs: Dict[str, int] = {}
        for p, n in (st.get("pages") or {}).items():
            sec, _ = section_at(tocs.get(pub, []), int(p))
            if sec:
                secs[sec] = secs.get(sec, 0) + n
        read_most = [{"section": k, "views": v} for k, v in sorted(secs.items(), key=lambda kv: -kv[1])]
    follows: Dict[str, int] = {}
    inds: Dict[str, int] = {}
    personal_n = 0
    async for s in db.subscribers.find({"library_id": lid}, {"_id": 0, "interests": 1, "industry": 1, "industries": 1, "personal": 1}):
        for t in s.get("interests", []) or []:
            follows[t] = follows.get(t, 0) + 1
        for i in personal.industries_of(s):
            if i != "Other":
                inds[i] = inds.get(i, 0) + 1
        personal_n += 1 if s.get("personal") else 0
    top = lambda d, n: [{"name": k, "readers": v} for k, v in sorted(d.items(), key=lambda kv: -kv[1])[:n]]
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == pub), None)
    return {"since": since[:10], "days": BRIEF_DAYS, "issue": issue_name(item) if item else "", "questions": questions, "comments": comments[:30],
            "comment_areas": top(areas, 10), "read_most": read_most[:10], "follows": top(follows, 12), "industries": top(inds, 12), "personal_readers": personal_n}


@api.get("/libraries/{lid}/brief")
async def next_issue_brief(lid: str, authorization: Optional[str] = Header(None)):
    ohash = await require_owner(authorization)
    lib = await owned_library(lid, ohash)
    out = await brief_inputs(lib)
    if not await prime_of(authorization):
        out.pop("personal_readers", None)
    saved = await db.briefs.find_one({"library_id": lid}, {"_id": 0}) or {}
    return {**out, "themes": saved.get("themes", []), "themes_at": saved.get("made_at", ""), "can_draft": bool(lens_mod.key())}


@api.post("/libraries/{lid}/brief/themes")
async def next_issue_themes(lid: str, authorization: Optional[str] = Header(None)):
    ohash = await require_owner(authorization)
    lib = await owned_library(lid, ohash)
    if await over_limit(f"themes:{lid}", 12, 86400):
        raise HTTPException(status_code=429, detail="That's enough drafts for today. Edit the last one, or try again tomorrow.")
    b = await brief_inputs(lib)
    themes = await lens_mod.write_themes(await firm_of(lib), [q["question"] for q in b["questions"]], [c["text"] for c in b["comments"]],
                                         [r["section"] for r in b["read_most"]], [f["name"] for f in b["follows"]])
    if not themes:
        raise HTTPException(status_code=503, detail="Couldn't draft themes just now. Try again in a minute.")
    await db.briefs.update_one({"library_id": lid}, {"$set": {"themes": themes, "made_at": now_iso()}}, upsert=True)
    return {"themes": themes, "themes_at": now_iso()}


# A short note each month from one colleague to each Personal edition reader, shown at the top
# of their space. Drafted from what that reader asked and read, then edited and signed by the
# colleague: nothing reaches the reader until someone publishes it.
class NoteIn(BaseModel):
    text: str = Field("", max_length=1200)
    publish: bool = False


async def note_context(lib: dict, sub: dict, pub: Optional[str]) -> dict:
    since = (datetime.now(timezone.utc) - timedelta(days=BRIEF_DAYS)).isoformat()
    labels = {i["flipbook_id"]: issue_name(i) for i in lib.get("items", [])}
    asked = [a["question"] async for a in db.asks.find({"library_id": lib["id"], "sid": sub["id"], "created_at": {"$gte": since}},
                                                        {"_id": 0, "question": 1}).sort("created_at", -1).limit(15)]
    read = [labels[r["flipbook_id"]] async for r in db.readlog.find({"sid": sub["id"]}, {"_id": 0, "flipbook_id": 1}).sort("last", -1).limit(8)
            if r.get("flipbook_id") in labels]
    said = [c["body"][:200] async for c in db.comments.find({"library_id": lib["id"], "sid": sub["id"], "created_at": {"$gte": since}},
                                                            {"_id": 0, "body": 1}).sort("created_at", -1).limit(8)]
    cards = []
    if pub:
        doc = await db.lens_personal.find_one({"library_id": lib["id"], "flipbook_id": pub, "sid": sub["id"]}, {"_id": 0, "cards": 1}) or {}
        cards = [c["headline"] for c in lens_mod.for_readers(doc.get("cards", []), 5)]
    return {"asked": asked, "read": read, "commented": said, "cards": cards}


async def firm_of(lib: dict) -> str:
    return (await get_brand(lib["owner_hash"]) or {}).get("name") or "the firm"


def note_view(n: Optional[dict]) -> Optional[dict]:
    if not n:
        return None
    return {k: n.get(k, "") for k in ("text", "status", "by_name", "by_title", "updated_at", "published_at", "drafted")}


@api.get("/libraries/{lid}/notes")
async def team_notes(lid: str, authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization)
    _, me = await caller(authorization)
    lib = await owned_library(lid, ohash)
    pub = await public_fid_of(lib)
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == pub), None)
    subs = [x for x in await db.subscribers.find({"library_id": lid, "personal": True}, {"_id": 0}).to_list(500) if mine is None or x["id"] in mine]
    notes = {n["sid"]: n async for n in db.team_notes.find({"library_id": lid, "flipbook_id": pub}, {"_id": 0})} if pub else {}
    preps = {n["sid"]: n async for n in db.prepared.find({"library_id": lid, "flipbook_id": pub}, {"_id": 0})} if pub else {}
    mats = {(m["scope"], m["key"]): material_view(m) async for m in db.material.find({"library_id": lid}, {"_id": 0, "texts": 0})}
    months = {d["sid"]: month_view(d) async for d in db.prime_input.find({"library_id": lid, "flipbook_id": pub}, {"_id": 0, "texts": 0})} if pub else {}
    earlier: Dict[str, dict] = {}  # last month's words, for reference
    async for d in db.prime_input.find({"library_id": lid, "flipbook_id": {"$ne": pub}}, {"_id": 0, "texts": 0}).sort("updated_at", -1):
        if d["sid"] not in earlier and month_view(d):
            earlier[d["sid"]] = {**month_view(d), "issue": issue_name(next((i for i in lib.get("items", []) if i["flipbook_id"] == d["flipbook_id"]), {"label": ""}))}
    out = []
    for s in sorted(subs, key=lambda s: s.get("name", "").lower()):
        out.append({"sid": s["id"], **reader_brief(s), "context": await note_context(lib, s, pub), "note": note_view(notes.get(s["id"])),
                    "material": mats.get(("reader", s["id"])), "prepared": prepared_view(preps.get(s["id"])),
                    "month": months.get(s["id"]), "last_month": earlier.get(s["id"])})
    used = sorted({i for s in subs for i in reader_keys(s)} | {k for (sc, k) in mats if sc == "industry" and mine is None})
    cycle = await prime_cycle(lid, pub) if pub else {}
    team = await prime_colleagues(ohash)
    names = {c["uid"]: c["name"] for c in team}
    for x in out:
        x["company_key"] = company_key(x.get("organisation", ""))
        x["company"] = mats.get(("company", x["company_key"])) if x["company_key"] else None
        x["company_shared_with"] = [y["name"] for y in out if y["sid"] != x["sid"] and x["company_key"] and company_key(y.get("organisation", "")) == x["company_key"]]
        x["state"] = prime_state(x, bool([k for k in reader_keys(next(s for s in subs if s["id"] == x["sid"])) if mats.get(("industry", k))]))
        x["owner_name"] = names.get((x.get("material") or {}).get("owner_uid"), "")
        x["overdue"] = x["state"] in ("setup", "draft", "check") and _ago(cycle.get("started_at")) > PRIME_DUE_DAYS * 86400
    return {"issue": issue_name(item) if item else "", "fid": pub, "readers": out, "can_draft": bool(lens_mod.key()),
            "questions": [{"key": k, "q": q, "hint": h} for k, q, h in PROFILE_QS], "colleagues": team if mine is None else [],
            "own_only": mine is not None, "can_approve": mine is None or names_approver(me), "rules": CONFIDENTIAL_RULES,
            "due": (datetime.fromisoformat(cycle["started_at"]) + timedelta(days=PRIME_DUE_DAYS)).isoformat() if cycle.get("started_at") else "",
            "all_industries_for_setup": [i for i in personal.INDUSTRIES],
            "industries": [{"key": k, "material": mats.get(("industry", k))} for k in used],
            "all_industries": [i for i in personal.INDUSTRIES if i != "Other"] + [lens_mod.ADVISERS], "paid_ai": GEMINI_PAID}


async def personal_reader(lid: str, sid: str) -> dict:
    sub = await db.subscribers.find_one({"library_id": lid, "id": sid}, {"_id": 0})
    if not sub or not sub.get("personal"):
        raise HTTPException(status_code=404, detail=f"Notes are for {PRIME} readers")
    return sub


@api.post("/libraries/{lid}/notes/{sid}/draft")
async def team_note_draft(lid: str, sid: str, authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    user, m = await caller(authorization)
    lib = await owned_library(lid, ohash)
    sub = await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    if await over_limit(f"note:{lid}", 120, 86400):
        raise HTTPException(status_code=429, detail="That's enough drafts for today. Write this one by hand, or try again tomorrow.")
    item = next(i for i in lib["items"] if i["flipbook_id"] == pub)
    ctx = await note_context(lib, sub, pub)
    text = await lens_mod.write_note(await firm_of(lib), issue_name(item), reader_brief(sub), ctx["asked"], ctx["read"] + ctx["cards"], ctx["commented"],
                                     user.get("name", ""), m.get("title", ""), knows=await material_for(lid, sub, files=False))
    if not text:
        raise HTTPException(status_code=503, detail="Couldn't draft a note just now. Write it by hand, or try again in a minute.")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    cur = await db.team_notes.find_one(where, {"_id": 0}) or {}
    await db.team_notes.update_one(where, {"$set": {"drafted": text, "updated_at": now_iso(), **({} if cur.get("status") == "published" else {"text": text, "status": "draft"})},
                                           "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    return {"note": note_view(await db.team_notes.find_one(where, {"_id": 0})), "draft": text}


@api.put("/libraries/{lid}/notes/{sid}")
async def team_note_save(lid: str, sid: str, body: NoteIn, authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization, sid, publish=body.publish)
    user, m = await caller(authorization)
    lib = await owned_library(lid, ohash)
    await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    await still_a_draft(db.team_notes, {"library_id": lid, "flipbook_id": pub, "sid": sid}, mine, m)
    text = body.text.strip()
    if body.publish and not text:
        raise HTTPException(status_code=400, detail="Write the note before showing it")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    upd = {"text": text, "updated_at": now_iso(), "by_uid": user["id"], "by_name": user.get("name", ""), "by_title": m.get("title", ""),
           "status": "published" if body.publish else "draft"}
    if body.publish:
        upd["published_at"] = now_iso()
    await db.team_notes.update_one(where, {"$set": upd, "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    return {"note": note_view(await db.team_notes.find_one(where, {"_id": 0}))}


# ---------------------------------------------------------------- team material (Personal edition)
# The communique team writes a few lines about a Personal edition reader's business, and can
# upload papers about it (a note on the business model, an industry primer), either for one
# reader or for a whole industry. From that material and this month's issue a colleague drafts
# a "Prepared for you" piece, edits it and approves it before it shows in the reader's space.
# The same lines also steer that reader's personal cards and the team note.
GEMINI_PAID = os.environ.get("GEMINI_PAID", "").strip() == "1"
MATERIAL_TYPES = {"application/pdf": "pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
                  "text/plain": "txt", "text/markdown": "md"}
MAX_MATERIAL = 10 * 1024 * 1024
MATERIAL_FILES = 6
MATERIAL_CHARS = 40000


class MaterialIn(BaseModel):
    about: Optional[str] = Field(None, max_length=3000)
    profile: Optional[Dict[str, str]] = None
    owner_uid: Optional[str] = None
    confirmed: bool = False  # the colleague confirms nothing confidential is in what they save (CONFIDENTIAL_RULES)


# What may and may not go into a Prime client's material. Shown beside the form and the upload, and
# confirmed by the colleague each time they save; the approver confirms it again for the piece.
CONFIDENTIAL_RULES = {
    "ok": ["Public facts: what the business does, where it operates, its sector, listed results and news",
           "General lines in your own words: the kind of transactions it has, the roles of the people reading"],
    "never": ["Working papers, accounts or figures that aren't public", "Notices, assessments, disputes or litigation",
              "Deals, restructurings or plans told to us in confidence", "Anything a client asked us to keep private"],
}


# The guided profile the team fills once for each Prime client. Short answers, in the team's own
# words; together they are what every month's piece is built from. "never" is kept out of drafts.
PROFILE_QS = [
    ("earns", "How does the business earn?", "What it sells or does, to whom, and roughly how big it is. Public facts only."),
    ("operates", "Where does it operate, and where do goods or money cross borders?", "States, sites, exports, imports, foreign group companies, services bought from abroad."),
    ("decides", "What does this reader decide or answer for?", "Their role in the firm's words: tax, treasury, compliance, the board."),
    ("watching", "What kind of updates matter most to them?", "Areas to watch, in general terms: GST on exports, TDS on contractors, related party rules."),
    ("knows", "What do they already know well?", "So the piece skips basics they would find obvious."),
    ("discussed", "What did we last discuss with them?", "A recent meeting, query or project, in a line or two."),
    ("never", "What should we never mention?", "Confidential matters, sensitive names, topics to avoid. Used only to keep them out."),
]
PROFILE_KEYS = [k for k, _, _ in PROFILE_QS]
# answered once per company and shared by everyone there (a CFO and a head of tax at the same firm);
# the rest is answered for each person
COMPANY_KEYS = ("earns", "operates")


COMPANY_TAILS = re.compile(r"(?:\s+(?:ltd|limited|pvt|private|llp|inc|incorporated|plc|corp|corporation|co|company))+$")


def company_key(org: str) -> str:
    """Harbour Lane Foods, Harbour Lane Foods Ltd and Harbour Lane Foods Private Limited are one company."""
    k = re.sub(r"[^a-z0-9]+", " ", (org or "").lower()).strip()
    k = COMPANY_TAILS.sub("", " " + k).strip() or k
    return k[:80]
PROFILE_NEEDED = ("earns", "decides")  # without these two a draft is too thin to be personal
PRIME_DUE_DAYS = 5  # pieces still unapproved this many days after an issue comes out are overdue


class PrepPoint(BaseModel):
    head: str = Field("", max_length=160)
    body: str = Field("", max_length=900)
    page: Optional[int] = None


class PreparedIn(BaseModel):
    title: str = Field("", max_length=160)
    intro: str = Field("", max_length=600)
    points: List[PrepPoint] = Field(default_factory=list, max_length=6)
    publish: bool = False
    ask_approval: bool = False  # a preparer has finished: whoever approves hears it on the bell
    nothing_confidential: bool = False  # the approver confirms the piece reveals nothing told to the firm in confidence


def reader_keys(sub: dict) -> List[str]:
    if describes_of(sub) == "adviser":
        return [lens_mod.ADVISERS]
    return [i for i in personal.industries_of(sub) if i != "Other"][:personal.MAX_INDUSTRIES]


def material_view(m: Optional[dict]) -> Optional[dict]:
    if not m:
        return None
    return {"about": m.get("about", ""), "files": [{k: f.get(k) for k in ("id", "name", "size", "chars", "at")} for f in m.get("files", [])],
            "profile": {k: (m.get("profile") or {}).get(k, "") for k in PROFILE_KEYS}, "owner_uid": m.get("owner_uid", ""),
            "by_name": m.get("by_name", ""), "updated_at": m.get("updated_at", "")}


PRIVATE_KEYS = ("never", "discussed")  # kept out of anything that shows without a colleague's approval


async def material_for(lid: str, sub: dict, files: bool = True, private: bool = True) -> str:
    """Everything the team has supplied for this reader, their own first, then their industries'.
    private=False leaves out the "never mention" list and what was last discussed with them, for prompts
    (the personal cards) that show without a colleague's approval."""
    ck = company_key(sub.get("organisation", ""))
    keys = [("reader", sub["id"])] + ([("company", ck)] if ck else []) + [("industry", k) for k in reader_keys(sub)]
    parts = []
    for scope, k in keys:
        m = await db.material.find_one({"library_id": lid, "scope": scope, "key": k}, {"_id": 0})
        if not m:
            continue
        if not private and m.get("held"):  # a preparer's lines wait here until a piece built from them is approved
            m = {**m, **{k: m["held"].get(k) for k in ("about", "profile")}, "files": [f for f in m.get("files", []) if f["id"] in m["held"].get("files", [])]}
        label = {"reader": "ABOUT THIS READER", "company": "ABOUT THEIR COMPANY"}.get(scope, f"ABOUT {k.upper()}")
        prof = m.get("profile") or {}
        answers = [f"- {q}: {prof[key]}" for key, q, _ in PROFILE_QS if key != "never" and prof.get(key) and (private or key not in PRIVATE_KEYS)]
        if answers:
            parts.append("CLIENT PROFILE (team's own words)\n" + "\n".join(answers))
        if private and prof.get("never"):
            parts.append(f"NEVER MENTION (keep every one of these out of the piece)\n{prof['never']}")
        if m.get("about"):
            parts.append(f"{label} (team's own words)\n{m['about']}")
        if files:
            for f in m.get("files", []):
                t = (m.get("texts") or {}).get(f["id"], "")
                if t:
                    parts.append(f"{label} (from {f['name']})\n{t}")
    return "\n\n".join(parts)


def material_text(data: bytes, ext: str) -> str:
    if ext == "pdf":
        import pymupdf
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            text = "\n".join(pg.get_text() for pg in doc)
    elif ext == "docx":
        import zipfile
        import xml.etree.ElementTree as ET
        from io import BytesIO
        with zipfile.ZipFile(BytesIO(data)) as z:
            root = ET.fromstring(z.read("word/document.xml"))
        w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        text = "\n".join("".join(t.text or "" for t in para.iter(w + "t")) for para in root.iter(w + "p"))
    else:
        text = data.decode("utf-8", errors="replace")
    text = re.sub(r"[ \t]+", " ", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()[:MATERIAL_CHARS]


async def material_scope(lid: str, scope: str, key: str) -> None:
    if scope == "reader":
        await personal_reader(lid, key)
    elif scope == "company":
        if not key or not [x async for x in db.subscribers.find({"library_id": lid, "personal": True}, {"_id": 0, "organisation": 1})
                           if company_key(x.get("organisation", "")) == key]:
            raise HTTPException(status_code=404, detail=f"Set the company of a {PRIME} reader first")
    elif scope != "industry" or not lens_key_ok(key):
        raise HTTPException(status_code=404, detail=f"Pick a {PRIME} reader or an industry")


async def material_touched(lid: str, scope: str, key: str) -> None:
    """New material: that reader's (or that industry's readers') personal cards are written again."""
    if scope == "reader":
        sids = [key]
    elif scope == "company":
        sids = [s["id"] async for s in db.subscribers.find({"library_id": lid, "personal": True}, {"_id": 0}) if company_key(s.get("organisation", "")) == key]
    else:
        sids = [s["id"] async for s in db.subscribers.find({"library_id": lid, "personal": True}, {"_id": 0}) if key in reader_keys(s)]
    if sids:
        await db.lens_personal.update_many({"library_id": lid, "sid": {"$in": sids}}, {"$set": {"toc_hash": ""}})


async def material_hold(lid: str, scope: str, key: str) -> None:
    """Before a preparer changes a client's material: keep it as it was for the personal cards, which show
    without anyone's approval. Released when someone who approves saves it or approves the client's piece."""
    where = {"library_id": lid, "scope": scope, "key": key}
    cur = await db.material.find_one(where, {"_id": 0, "about": 1, "profile": 1, "files": 1, "held": 1}) or {}
    if not cur.get("held"):
        held = {"about": cur.get("about", ""), "profile": cur.get("profile") or {}, "files": [f["id"] for f in cur.get("files", [])], "at": now_iso()}
        await db.material.update_one(where, {"$set": {"held": held}, "$setOnInsert": {"created_at": now_iso()}}, upsert=True)


async def material_release(lid: str, sub: dict) -> None:
    ck = company_key(sub.get("organisation", ""))
    for scope, key in [("reader", sub["id"])] + ([("company", ck)] if ck else []):
        res = await db.material.update_one({"library_id": lid, "scope": scope, "key": key, "held": {"$exists": True}}, {"$unset": {"held": ""}})
        if res.modified_count:
            await material_touched(lid, scope, key)


async def material_save(lid: str, scope: str, key: str, user: dict, upd: dict, hold: bool = False) -> dict:
    where = {"library_id": lid, "scope": scope, "key": key}
    if hold:
        await material_hold(lid, scope, key)
    await db.material.update_one(where, {**upd, "$set": {**upd.get("$set", {}), "updated_at": now_iso(), "by_name": user.get("name", "")},
                                         "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    if not hold:
        await material_touched(lid, scope, key)
    return material_view(await db.material.find_one(where, {"_id": 0, "texts": 0}))


@api.put("/libraries/{lid}/material/{scope}/{key}")
async def material_put(lid: str, scope: str, key: str, body: MaterialIn, authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization, approve=body.owner_uid is not None, **prime_gate_for(scope, key))
    user, m = await caller(authorization)
    await owned_library(lid, ohash)
    await material_scope(lid, scope, key)
    upd = {}
    # typed lines need no tick (Ali, 25 Dec): the screen shows a reminder beside them. Files and approvals still ask.
    if (body.about is not None or body.profile is not None) and body.confirmed:
        upd.update({"confirmed_by": user.get("name", ""), "confirmed_at": now_iso()})
    if body.about is not None:
        upd["about"] = body.about.strip()
    if body.profile is not None:
        answers = {k: str(v or "").strip()[:600] for k, v in body.profile.items() if k in PROFILE_KEYS}
        if scope == "reader":
            # answers about the company go to the company, shared by everyone there, so one Save covers the whole step
            sub = await personal_reader(lid, key)
            ck = company_key(sub.get("organisation", ""))
            shared = {k: answers.pop(k) for k in COMPANY_KEYS if k in answers} if ck else {}
            if shared:  # a preparer's lines wait for approval here too
                held = needs_approval(mine, m)
                await material_save(lid, "company", ck, user, {"$set": {f"profile.{k}": v for k, v in shared.items()}, **({} if held else {"$unset": {"held": ""}})}, held)
        # only the answers sent are changed: a form that didn't load the company's answers can't wipe them
        upd.update({f"profile.{k}": v for k, v in answers.items()})
    if body.owner_uid is not None and scope == "reader":
        if body.owner_uid and body.owner_uid not in {c["uid"] for c in await prime_colleagues(ohash)}:
            raise HTTPException(status_code=400, detail="Pick a colleague from your team")
        upd["owner_uid"] = body.owner_uid
    hold = needs_approval(mine, m)
    if not hold and (body.about is not None or body.profile is not None):
        return {"material": await material_save(lid, scope, key, user, {"$set": upd, "$unset": {"held": ""}})}
    return {"material": await material_save(lid, scope, key, user, {"$set": upd}, hold)}


async def read_material_file(file: UploadFile) -> tuple:
    """(data, ext, text, name) of an uploaded PDF, Word or text file, or a plain reason it can't be used."""
    name = (file.filename or "").strip()[:120]
    ext = MATERIAL_TYPES.get((file.content_type or "").lower()) or {"pdf": "pdf", "docx": "docx", "txt": "txt", "md": "md"}.get(name.rsplit(".", 1)[-1].lower())
    if not ext:
        raise HTTPException(status_code=400, detail="Upload a PDF, a Word file (.docx) or a text file")
    data = await file.read()
    if len(data) > MAX_MATERIAL:
        raise HTTPException(status_code=413, detail="File too large (max 10 MB)")
    if (ext == "pdf" and not data.startswith(b"%PDF")) or (ext == "docx" and not data.startswith(b"PK")):
        raise HTTPException(status_code=400, detail="The file content doesn't match its type")
    try:
        text = await asyncio.to_thread(material_text, data, ext)
    except Exception:
        raise HTTPException(status_code=400, detail="Couldn't read that file. Try saving it as PDF.")
    if len(text) < 40:
        raise HTTPException(status_code=400, detail="There's no readable text in that file. A scanned PDF needs to be typed text first.")
    return data, ext, text, name


@api.post("/libraries/{lid}/material/{scope}/{key}/files")
async def material_upload(lid: str, scope: str, key: str, file: UploadFile = File(...), confirmed: str = Form(""), authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization, **prime_gate_for(scope, key))
    if confirmed != "1":
        raise HTTPException(status_code=400, detail="Confirm that nothing confidential is in the file before uploading")
    user, m = await caller(authorization)
    await owned_library(lid, ohash)
    await material_scope(lid, scope, key)
    cur = await db.material.find_one({"library_id": lid, "scope": scope, "key": key}, {"_id": 0, "files": 1}) or {}
    if len(cur.get("files", [])) >= MATERIAL_FILES:
        raise HTTPException(status_code=400, detail=f"Up to {MATERIAL_FILES} files each. Remove one first.")
    data, ext, text, name = await read_material_file(file)
    ctype = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}.get(ext, "text/plain")
    path = await store_file(data, ctype, ext, "material", ohash, name, private=True)
    fid = uuid.uuid4().hex[:12]
    entry = {"id": fid, "name": name or f"file.{ext}", "size": len(data), "chars": len(text), "path": path, "at": now_iso()}
    return {"material": await material_save(lid, scope, key, user, {"$push": {"files": entry}, "$set": {f"texts.{fid}": text}}, needs_approval(mine, m))}


@api.delete("/libraries/{lid}/material/{scope}/{key}/files/{fid}")
async def material_unfile(lid: str, scope: str, key: str, fid: str, authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization, **prime_gate_for(scope, key))
    user, m = await caller(authorization)
    await owned_library(lid, ohash)
    await material_scope(lid, scope, key)
    cur = await db.material.find_one({"library_id": lid, "scope": scope, "key": key}, {"_id": 0, "files": 1}) or {}
    gone = next((f for f in cur.get("files", []) if f["id"] == fid), None)
    if not gone:
        raise HTTPException(status_code=404, detail="File not found")
    await drop_stored([gone["path"]])
    return {"material": await material_save(lid, scope, key, user, {"$pull": {"files": {"id": fid}}, "$unset": {f"texts.{fid}": ""}}, needs_approval(mine, m))}


# Who does Prime work. Any colleague, partner to executive, can be the one responsible for a client
# and gets that client's reminders. PRIME_TEAM_ACCESS decides whether a colleague below Manager may
# also open and prepare the clients mapped to them (approval always stays with the owner, Managers and
# Senior leadership). Off: for now only the colleagues chosen on the Team page see Prime (sees_prime).
# A Preparer (Team page) opens the clients mapped to them the same way, while that level is switched on.
PRIME_TEAM_ACCESS = os.environ.get("PRIME_TEAM_ACCESS", "").strip() == "1"


async def works_prime(m: dict) -> bool:
    """May open and prepare the Prime clients mapped to them, without seeing who else is Prime."""
    if is_preparer(m):
        return await preparers_on(m["workspace_id"])
    return PRIME_TEAM_ACCESS


def names_approver(m: dict) -> bool:
    """A preparer someone who sees Prime has named to approve pieces for the clients they look after."""
    return is_preparer(m) and bool(m.get("approves_prime"))


def needs_approval(mine: Optional[set], m: dict) -> bool:
    return mine is not None and not names_approver(m)


async def still_a_draft(coll, where: dict, mine: Optional[set], m: dict) -> None:
    """What a client already sees can't be changed or taken back by someone who doesn't approve."""
    if needs_approval(mine, m) and (await coll.find_one(where, {"_id": 0, "status": 1}) or {}).get("status") == "published":
        raise HTTPException(status_code=409, detail="This is approved and with the client. Ask whoever approved it to change it.")


def prime_gate_for(scope: str, key: str) -> dict:
    """What a mapped colleague must look after to touch this material: the client, or a client at that company."""
    return {"sid": key} if scope == "reader" else {"company": key} if scope == "company" else {"sid": ""}


async def prime_gate(lid: str, authorization: Optional[str], sid: Optional[str] = None, approve: bool = False, company: Optional[str] = None,
                     publish: bool = False) -> tuple:
    """(workspace, mine): mine is None for someone who sees every reader, else the Prime clients mapped to
    this colleague. Assigning colleagues (approve) and industry material stay with those who see Prime; showing a
    piece to a client (publish) too, except for a preparer they named for it, and then only for that preparer's clients."""
    claims, m = await member_of(authorization)
    ohash = ws_owner(claims["ws"])
    if await sees_prime(m):
        return ohash, None
    if approve or (publish and not names_approver(m)):
        raise HTTPException(status_code=403, detail="Only the colleagues chosen on the Team page approve Prime pieces.")
    if not await works_prime(m):
        raise HTTPException(status_code=403, detail="Only the colleagues chosen on the Team page see Prime.")
    mine = {x["key"] async for x in db.material.find({"library_id": lid, "scope": "reader", "owner_uid": claims["uid"]}, {"_id": 0, "key": 1})}
    if sid is not None and sid not in mine:
        raise HTTPException(status_code=403, detail="This client is looked after by another colleague.")
    if company is not None and not [x async for x in db.subscribers.find({"library_id": lid, "id": {"$in": list(mine)}}, {"_id": 0, "organisation": 1})
                                    if company_key(x.get("organisation", "")) == company]:
        raise HTTPException(status_code=403, detail="None of the clients you look after is at this company.")
    return ohash, mine


async def prime_colleagues(ohash: str) -> List[dict]:
    """Every colleague in the workspace, and whether they can open Prime work today."""
    ws = ohash[3:]
    out = []
    async for m in db.members.find({"workspace_id": ws}, {"_id": 0}):
        u = await db.users.find_one({"id": m["user_id"]}, {"_id": 0, "name": 1})
        ok = await sees_prime(m)
        out.append({"uid": m["user_id"], "name": (u or {}).get("name", ""), "title": m.get("title", ""),
                    "approves": ok or names_approver(m), "can_open": ok or await works_prime(m)})
    return sorted(out, key=lambda c: c["name"].lower())


async def prime_cycle(lid: str, fid: str) -> dict:
    """When an issue first came out for Prime work: the clock for 'overdue' starts there."""
    cur = await db.prime_cycles.find_one({"library_id": lid, "flipbook_id": fid}, {"_id": 0})
    if cur:
        return cur
    doc = {"library_id": lid, "flipbook_id": fid, "started_at": now_iso()}
    await db.prime_cycles.update_one({"library_id": lid, "flipbook_id": fid}, {"$setOnInsert": doc}, upsert=True)
    return await db.prime_cycles.find_one({"library_id": lid, "flipbook_id": fid}, {"_id": 0}) or doc


def profile_ready(m: Optional[dict], company: Optional[dict] = None) -> bool:
    prof = {**((company or {}).get("profile") or {}), **{k: v for k, v in ((m or {}).get("profile") or {}).items() if v}}
    return all(prof.get(k) for k in PROFILE_NEEDED) or bool((m or {}).get("files")) or bool((company or {}).get("files"))


def prime_state(row: dict, industry_material: bool) -> str:
    """setup: the profile is too thin to draft from; draft: ready for this month's draft; check: a draft waits
    for a colleague; shown: approved and in their space; seen: they opened it."""
    p = row.get("prepared") or {}
    if p.get("status") == "published":
        return "seen" if p.get("seen_at") else "shown"
    if p.get("status") == "draft":
        return "check"
    return "draft" if profile_ready(row.get("material"), row.get("company")) or industry_material else "setup"


class PrimeSetup(BaseModel):
    organisation: Optional[str] = Field(None, max_length=120)
    designation: Optional[str] = Field(None, max_length=120)
    industries: Optional[List[str]] = None
    describes: Optional[Literal["one", "group", "adviser"]] = None


@api.put("/libraries/{lid}/prime/{sid}/reader")
async def prime_reader_setup(lid: str, sid: str, body: PrimeSetup, authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    """The team fills in what a quick sign-up left out: company, role and industries. Not for preparers: the
    reader sees these at once, and the company decides whose shared answers a colleague can open."""
    if is_preparer((await member_of(authorization))[1]):
        raise HTTPException(status_code=403, detail="Ask the owner to change a client's company, role or industries.")
    await owned_library(lid, ohash)
    await personal_reader(lid, sid)
    upd = {}
    if body.organisation is not None:
        upd["organisation"] = body.organisation.strip()
    if body.designation is not None:
        upd["designation"] = body.designation.strip()
    if body.industries is not None:
        inds = [i for i in dict.fromkeys(body.industries) if i in personal.INDUSTRIES][:personal.MAX_INDUSTRIES]
        upd["industries"] = inds
        if inds:
            upd["industry"] = inds[0]
    if body.describes is not None:
        upd["describes"] = body.describes
    if upd:
        await db.subscribers.update_one({"library_id": lid, "id": sid}, {"$set": {**upd, "updated_at": now_iso()}})
    sub = await db.subscribers.find_one({"library_id": lid, "id": sid}, {"_id": 0})
    return {"reader": reader_brief(sub)}


class DraftWaitingIn(BaseModel):
    skip: List[str] = Field(default_factory=list, max_length=500)  # clients that already failed in this run


@api.post("/libraries/{lid}/prepared/draft-waiting")
async def prepared_draft_waiting(lid: str, body: Optional[DraftWaitingIn] = None, authorization: Optional[str] = Header(None)):
    """Drafts, a few at a time, every Prime client whose profile is ready and who has nothing for this issue yet.
    The screen calls again while some are left, passing the ones that failed so the next ones get their turn."""
    skip = set((body.skip if body else []) or [])
    ohash, mine = await prime_gate(lid, authorization)
    lib = await owned_library(lid, ohash)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    have = {p["sid"] async for p in db.prepared.find({"library_id": lid, "flipbook_id": pub}, {"_id": 0, "sid": 1})}
    todo = []
    async for sub in db.subscribers.find({"library_id": lid, "personal": True}, {"_id": 0}):
        if sub["id"] not in have and sub["id"] not in skip and (mine is None or sub["id"] in mine) and (await material_for(lid, sub)).strip():
            todo.append(sub)
    done, failed, stop = [], [], False
    for sub in todo[:3]:
        try:
            await prepared_draft(lid, sub["id"], authorization)
            done.append(sub["id"])
        except HTTPException as e:
            failed.append({"sid": sub["id"], "name": sub.get("name", ""), "why": str(e.detail)})
            if e.status_code == 429:
                stop = True  # the AI allowance is used up: trying the rest now would fail the same way
                break
    # drafted without a word from the team this month: the list marks them, and the screen says how many
    quiet = [x for x in done if not (await month_input_text(lid, pub, x)).strip()]
    return {"done": done, "failed": failed, "stop": stop, "no_input": quiet, "left": max(0, len(todo) - len(done) - len(failed))}


@api.post("/public/libraries/{slug}/prepared/seen")
async def prepared_seen(slug: str, x_reader: Optional[str] = Header(None)):
    """A Prime client opened their piece: the team sees it in the Prime list."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "items": 1})
    rd = read_reader(x_reader)
    if not lib or not rd or rd.get("lib") != lib["id"]:
        return {"ok": False}
    ses = session_of(rd, await db.subscribers.find_one({"library_id": lib["id"], "id": rd["sid"]}, {"_id": 0, "id": 1, "sessions_from": 1, "proven_from": 1}))
    if not ses or not ses["strong"]:
        return {"ok": False}
    pub = await public_fid_of(lib)
    where = {"library_id": lib["id"], "flipbook_id": pub, "sid": rd["sid"], "status": "published"}
    cur = await db.prepared.find_one(where, {"_id": 0, "seen_at": 1})
    if cur is None:
        return {"ok": False}
    await db.prepared.update_one(where, {"$inc": {"opens": 1}, "$set": {"last_seen": now_iso(), **({} if cur.get("seen_at") else {"seen_at": now_iso()})}})
    return {"ok": True}


async def check_prime(lib: dict) -> None:
    """When an issue is out, each colleague looking after Prime clients hears it once on the bell, and again
    if their pieces are still unapproved when they fall due."""
    pub = await public_fid_of(lib)
    if not pub:
        return
    subs = await db.subscribers.find({"library_id": lib["id"], "personal": True}, {"_id": 0, "id": 1, "name": 1}).to_list(500)
    if not subs:
        return
    cycle = await prime_cycle(lib["id"], pub)
    ws = lib["owner_hash"][3:]
    done = {p["sid"] async for p in db.prepared.find({"library_id": lib["id"], "flipbook_id": pub, "status": "published"}, {"_id": 0, "sid": 1})}
    owners = {m["key"]: m.get("owner_uid") async for m in db.material.find({"library_id": lib["id"], "scope": "reader"}, {"_id": 0, "key": 1, "owner_uid": 1})}
    # only colleagues who may open Prime hear about it: a mapped colleague only once team access is on
    team = await db.members.find({"workspace_id": ws}, {"_id": 0}).to_list(500)
    viewers = [x["user_id"] for x in team if await sees_prime(x)]
    workers = set(viewers) | {x["user_id"] for x in team if await works_prime(x)}
    by: Dict[str, list] = {}
    for sub in subs:
        if sub["id"] in done:
            continue
        mapped = owners.get(sub["id"])
        for uid in ([mapped] if mapped and mapped in workers else viewers):
            by.setdefault(uid, []).append(sub.get("name") or "A client")
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == pub), {})
    issue = issue_name(item) if item else "the new issue"
    url = f"/libraries/{lib['id']}?tab=next&part=prime"
    late = _ago(cycle.get("started_at")) > PRIME_DUE_DAYS * 86400
    for uid, names in by.items():
        n = len(names)
        who = ", ".join(names[:4]) + (f" and {n - 4} more" if n > 4 else "")
        if late:
            await tell(ws, [uid], "prime-late", f"{pub}:{uid}", f"{n} Prime {'piece is' if n == 1 else 'pieces are'} overdue for {issue}", who, url, lib["id"])
        else:
            await tell(ws, [uid], "prime", f"{pub}:{uid}", f"{issue} is out: {n} Prime {'piece' if n == 1 else 'pieces'} to prepare", who, url, lib["id"])


# What the colleague who knows a Prime client wants to tell them this month: a few lines, or a short note
# uploaded as a file. Kept per issue, so each month starts empty. Optional: a draft can go ahead without it,
# and the Prime list marks who has none. Never sent to the personal cards, which show without approval.
MONTH_FILES = 2


async def month_input_text(lid: str, fid: str, sid: str) -> str:
    d = await db.prime_input.find_one({"library_id": lid, "flipbook_id": fid, "sid": sid}, {"_id": 0}) or {}
    parts = [d.get("text", "").strip()] + [f"(from {f['name']})\n{(d.get('texts') or {}).get(f['id'], '')}" for f in d.get("files", [])]
    return "\n\n".join(p for p in parts if p.strip())


def month_view(d: Optional[dict]) -> Optional[dict]:
    if not d or not (d.get("text") or d.get("files")):
        return None
    return {"text": d.get("text", ""), "files": [{k: f.get(k) for k in ("id", "name", "size", "at")} for f in d.get("files", [])],
            "by_name": d.get("by_name", ""), "updated_at": d.get("updated_at", "")}


class MonthIn(BaseModel):
    text: str = Field("", max_length=3000)


@api.put("/libraries/{lid}/prime/{sid}/month")
async def month_put(lid: str, sid: str, body: MonthIn, authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    user, _ = await caller(authorization)
    lib = await owned_library(lid, ohash)
    await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    await db.prime_input.update_one(where, {"$set": {"text": body.text.strip(), "by_name": user.get("name", ""), "updated_at": now_iso()},
                                            "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    return {"month": month_view(await db.prime_input.find_one(where, {"_id": 0}))}


@api.post("/libraries/{lid}/prime/{sid}/month/files")
async def month_upload(lid: str, sid: str, file: UploadFile = File(...), confirmed: str = Form(""), authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    if confirmed != "1":
        raise HTTPException(status_code=400, detail="Confirm that nothing confidential is in the file before uploading")
    user, _ = await caller(authorization)
    lib = await owned_library(lid, ohash)
    await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    cur = await db.prime_input.find_one(where, {"_id": 0, "files": 1}) or {}
    if len(cur.get("files", [])) >= MONTH_FILES:
        raise HTTPException(status_code=400, detail=f"Up to {MONTH_FILES} files a month. Remove one first.")
    data, ext, text, name = await read_material_file(file)
    ctype = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}.get(ext, "text/plain")
    path = await store_file(data, ctype, ext, "material", ohash, name, private=True)
    fid = uuid.uuid4().hex[:12]
    entry = {"id": fid, "name": name or f"file.{ext}", "size": len(data), "path": path, "at": now_iso()}
    await db.prime_input.update_one(where, {"$push": {"files": entry}, "$set": {f"texts.{fid}": text, "by_name": user.get("name", ""), "updated_at": now_iso()},
                                            "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    return {"month": month_view(await db.prime_input.find_one(where, {"_id": 0}))}


@api.delete("/libraries/{lid}/prime/{sid}/month/files/{fid}")
async def month_unfile(lid: str, sid: str, fid: str, authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    lib = await owned_library(lid, ohash)
    pub = await public_fid_of(lib)
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    cur = await db.prime_input.find_one(where, {"_id": 0, "files": 1}) or {}
    gone = next((f for f in cur.get("files", []) if f["id"] == fid), None)
    if not gone:
        raise HTTPException(status_code=404, detail="File not found")
    await drop_stored([gone["path"]])
    await db.prime_input.update_one(where, {"$pull": {"files": {"id": fid}}, "$unset": {f"texts.{fid}": ""}})
    return {"month": month_view(await db.prime_input.find_one(where, {"_id": 0}))}


def prepared_view(n: Optional[dict]) -> Optional[dict]:
    if not n:
        return None
    return {k: n.get(k, "") for k in ("title", "intro", "points", "status", "by_name", "by_title", "updated_at", "published_at", "sources", "seen_at", "opens", "asked_at", "asked_by")}


@api.post("/libraries/{lid}/prepared/{sid}/draft")
async def prepared_draft(lid: str, sid: str, authorization: Optional[str] = Header(None)):
    ohash, _ = await prime_gate(lid, authorization, sid)
    await caller(authorization)
    lib = await owned_library(lid, ohash)
    sub = await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    material = await material_for(lid, sub)
    if not material.strip():
        raise HTTPException(status_code=400, detail="Add a few lines about their business, or upload a file, first. The piece is built from your material.")
    if await over_limit(f"prep:{lid}", 60, 86400):
        raise HTTPException(status_code=429, detail="That's enough drafts for today. Edit the last one, or try again tomorrow.")
    item = next(i for i in lib["items"] if i["flipbook_id"] == pub)
    pages = "\n\n".join([f"[PAGE {p['page'] + 1}]\n{clean_page_text(p['text'])[:5000]}"
                          async for p in db.pagetext.find({"flipbook_id": pub}, {"_id": 0}).sort("page", 1) if len(p.get("text", "")) > 60])
    ctx = await note_context(lib, sub, pub)
    month = await month_input_text(lid, pub, sid)
    out = await lens_mod.write_prepared(await firm_of(lib), issue_name(item), reader_brief(sub), material, pages, ctx["asked"], ctx["read"], month=month)
    if not out:
        raise HTTPException(status_code=503, detail="No draft passed our checks (only your material and the issue, nothing that reads as selling). "
                                                    "Add a line or two to the profile and try once more, or write it by hand.")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    cur = await db.prepared.find_one(where, {"_id": 0}) or {}
    ck = company_key(sub.get("organisation", ""))
    ors = [{"scope": "reader", "key": sid}, {"scope": "industry", "key": {"$in": reader_keys(sub)}}] + ([{"scope": "company", "key": ck}] if ck else [])
    mats = [m async for m in db.material.find({"library_id": lid, "$or": ors}, {"_id": 0, "files.name": 1, "about": 1, "profile": 1, "scope": 1, "key": 1})]
    order = {"reader": 0, "company": 1, "industry": 2}
    mats.sort(key=lambda m: order.get(m["scope"], 3))
    sources = ["This month from the team"] if month.strip() else []
    for m in mats:
        prof = any(v for k, v in (m.get("profile") or {}).items() if k != "never" and v)
        if m["scope"] == "reader":
            sources += (["Client profile"] if prof else []) + (["Your lines"] if m.get("about") else [])
        elif m["scope"] == "company":
            sources += [f"Company profile ({sub.get('organisation') or ck})"] if prof or m.get("about") else []
        elif m.get("about"):
            sources.append(f"{m['key']} lines")
    sources += [f["name"] for m in mats for f in m.get("files", [])]
    upd = {"drafted": out, "updated_at": now_iso(), "sources": sources}
    if cur.get("status") != "published":
        upd.update({**out, "status": "draft", "asked_at": "", "asked_by": ""})
    await db.prepared.update_one(where, {"$set": upd, "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    return {"prepared": prepared_view(await db.prepared.find_one(where, {"_id": 0})), "draft": out}


@api.put("/libraries/{lid}/prepared/{sid}")
async def prepared_save(lid: str, sid: str, body: PreparedIn, authorization: Optional[str] = Header(None)):
    ohash, mine = await prime_gate(lid, authorization, sid, publish=body.publish)
    user, m = await caller(authorization)
    lib = await owned_library(lid, ohash)
    sub = await personal_reader(lid, sid)
    pub = await public_fid_of(lib)
    if not pub:
        raise HTTPException(status_code=404, detail="No issue is out yet")
    await still_a_draft(db.prepared, {"library_id": lid, "flipbook_id": pub, "sid": sid}, mine, m)
    asks = body.ask_approval and not body.publish
    points = [{"head": p.head.strip(), "body": p.body.strip(), "page": p.page if p.page and p.page > 0 else None} for p in body.points if p.head.strip() or p.body.strip()]
    title, intro = body.title.strip(), body.intro.strip()
    if (body.publish or asks) and (not title or not points):
        raise HTTPException(status_code=400, detail="It needs a title and at least one point first")
    if body.publish and not body.nothing_confidential:
        raise HTTPException(status_code=400, detail="Confirm that the piece reveals nothing the client told us in confidence")
    if body.publish or asks:
        said = " ".join([title, intro] + [p["head"] + " " + p["body"] for p in points])
        hit = lens_mod.SALES.search(said)
        if hit:
            raise HTTPException(status_code=400, detail=f"\"{hit.group(0)}\" reads as selling. Reword it before showing it.")
    where = {"library_id": lid, "flipbook_id": pub, "sid": sid}
    upd = {"title": title, "intro": intro, "points": points, "updated_at": now_iso(), "by_uid": user["id"], "by_name": user.get("name", ""),
           "by_title": m.get("title", ""), "status": "published" if body.publish else "draft",
           **({"asked_at": now_iso() if asks else "", "asked_by": user.get("name", "") if asks else ""} if asks or body.publish or needs_approval(mine, m) else {})}
    if body.publish:
        upd["published_at"] = now_iso()
    await db.prepared.update_one(where, {"$set": upd, "$setOnInsert": {"created_at": now_iso()}}, upsert=True)
    if body.publish:
        await material_release(lid, sub)
    if asks:
        ws = ohash[3:]
        to = [x["user_id"] async for x in db.members.find({"workspace_id": ws}, {"_id": 0}) if x["user_id"] != user["id"] and await sees_prime(x)]
        await tell(ws, to, "prime-check", f"{pub}:{sid}", f"{user.get('name') or 'A colleague'} sent a Prime piece for you to approve", sub.get("name", ""),
                   f"/libraries/{lid}?tab=next&part=prime", lid)
    return {"prepared": prepared_view(await db.prepared.find_one(where, {"_id": 0}))}


# ---------------------------------------------------------------- audio briefings
class AudioSection(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    page: int = Field(0, ge=0, le=2000)
    text: str = Field(min_length=1, max_length=4000)


MAX_AUDIO_BYTES = 60 * 1024 * 1024


class AudioScript(BaseModel):
    sections: List[AudioSection] = Field(min_length=1, max_length=120)  # a whole issue read page by page can run long


async def audio_doc(lid: str, fid: str) -> dict:
    import audio as audio_mod
    doc = await db.audio.find_one({"library_id": lid, "flipbook_id": fid}, {"_id": 0}) or {"status": "none"}
    if doc.get("error"):
        doc["error"] = audio_mod.plain_reason(doc["error"])
    return doc


@api.get("/libraries/{lid}/items/{fid}/audio")
async def audio_get(lid: str, fid: str, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    return await audio_doc(lid, fid)


@api.post("/libraries/{lid}/items/{fid}/audio/draft")
async def audio_draft(lid: str, fid: str, kind: str = "briefing", ohash: str = Depends(require_owner)):
    """kind: "briefing" (two to three minutes) or "reading" (the whole issue, page by page)."""
    import audio as audio_mod
    lib = await owned_library(lid, ohash)
    item = next((i for i in lib.get("items", []) if i["flipbook_id"] == fid), None)
    if not item:
        raise HTTPException(status_code=404, detail="Issue not found")
    pages = [{**p, "text": clean_page_text(p["text"])} async for p in db.pagetext.find({"flipbook_id": fid}, {"_id": 0}).sort("page", 1)]
    brand = await get_brand(ohash) or {}
    firm = brand.get("name") or "the publisher"
    kind = "reading" if kind == "reading" else "briefing"
    draft = audio_mod.draft_reading if kind == "reading" else audio_mod.draft_script
    try:
        sections = await draft(pages, firm=firm, short=firm_short(firm) or firm, title=lib["title"], issue=issue_name(item))
    except audio_mod.AudioError as e:
        raise HTTPException(status_code=503, detail=str(e))
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "draft", "script": sections, "kind": kind, "script_kind": kind, "stopped": False, "updated_at": now_iso(), "error": ""}}, upsert=True)
    return await audio_doc(lid, fid)


@api.put("/libraries/{lid}/items/{fid}/audio/script")
async def audio_save(lid: str, fid: str, body: AudioScript, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    cur = await audio_doc(lid, fid)
    if cur.get("status") == "generating":
        raise HTTPException(status_code=409, detail="The audio is being made from the approved script. Wait for it to finish.")
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"script": [x.model_dump() for x in body.sections], "updated_at": now_iso(),
                                                                              **({"status": "draft"} if cur.get("status") in ("none", "draft", "failed", "queued", "waiting") else {"edited_after": True})}}, upsert=True)
    return await audio_doc(lid, fid)


def next_allowance() -> str:
    """When Google's daily allowance comes back: midnight Pacific time, plus a few minutes."""
    try:
        from zoneinfo import ZoneInfo
        pt = datetime.now(ZoneInfo("America/Los_Angeles"))
        back = (pt + timedelta(days=1)).replace(hour=0, minute=10, second=0, microsecond=0)
        return back.astimezone(timezone.utc).isoformat()
    except Exception:
        now = datetime.now(timezone.utc)
        return (now + timedelta(days=1)).replace(hour=8, minute=10, second=0, microsecond=0).isoformat()


def reads_in_page_order(parts: list) -> bool:
    """A whole-issue reading goes page by page; a short briefing jumps to what matters most."""
    pages = [p.get("page", 0) for p in parts]
    return pages == sorted(pages)


def live_audio_kind(a: dict) -> str:
    """What the published file is. "kind" is what was last asked for, which can be a reading
    still in the queue while the old briefing stays live."""
    if a.get("live_kind"):
        return a["live_kind"]
    kind = a.get("kind", "briefing")
    return "briefing" if kind == "reading" and not reads_in_page_order(a.get("chapters") or []) else kind


def reading_words(a: dict) -> bool:
    """True when the words of a page-by-page reading are already written for this issue."""
    if not a.get("script") or a.get("kind") != "reading":
        return False
    return a["script_kind"] == "reading" if a.get("script_kind") else reads_in_page_order(a["script"])


class PartCache:
    """Finished parts of one issue's audio, kept until the whole file is made. A part is
    reused only while its words are unchanged."""
    def __init__(self, fid: str):
        self.fid = fid

    @staticmethod
    def h(text: str) -> str:
        return hashlib.sha1(text.encode()).hexdigest()

    async def get(self, i: int, text: str):
        d = await db.audio_parts.find_one({"flipbook_id": self.fid, "i": i, "h": self.h(text)})
        return (bytes(d["mp3"]), d["secs"]) if d else None

    async def put(self, i: int, text: str, mp3: bytes, secs: float) -> None:
        await db.audio_parts.update_one({"flipbook_id": self.fid, "i": i}, {"$set": {"h": self.h(text), "mp3": mp3, "secs": secs, "at": now_iso()}}, upsert=True)


AUDIO_RUNNING: set = set()
RETRY_HOURS = [1, 3, 12, 24]  # after a fault, before an issue is marked as not working


class AudioPaused(Exception):
    pass


async def audio_paused(lid: str) -> bool:
    return bool(((await db.libraries.find_one({"id": lid}, {"_id": 0, "audio_paused": 1})) or {}).get("audio_paused"))


async def hold_for_allowance() -> None:
    """The voice allowance is shared, so everything else that would be voiced waits as well."""
    back = next_allowance()
    await db.audio.update_many({"$or": [{"status": "waiting"}, {"status": "queued", "auto": True}], "resume_at": {"$not": {"$gt": back}}}, {"$set": {"resume_at": back}})


async def audio_retry(lid: str, fid: str, e: Exception, back_to: str) -> None:
    """A fault is usually passing, so the issue goes back in line, a little later each time.
    After the last try it is marked as failed, with the reason for the dashboard."""
    import audio as audio_mod
    tries = (await audio_doc(lid, fid)).get("tries", 0)
    done = {"error": audio_mod.plain_reason(str(e)), "tries": tries + 1}
    if isinstance(e, audio_mod.SetupError) or tries >= len(RETRY_HOURS):
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {**done, "status": "failed"}, "$unset": {"resume_at": ""}})
        return
    later = (datetime.now(timezone.utc) + timedelta(hours=RETRY_HOURS[tries])).isoformat()
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {**done, "status": back_to, "resume_at": later}})


async def audio_job(lid: str, fid: str, ohash: str, sections: list, queued: bool = False) -> None:
    """queued: made by the queue, so it stops at the next page when the queue is paused."""
    import audio as audio_mod
    if fid in AUDIO_RUNNING:
        return
    AUDIO_RUNNING.add(fid)
    try:
        async def progress(done: int, total: int) -> None:
            if done > ((await audio_doc(lid, fid)).get("progress") or [0])[0]:  # a new page, not one kept from before
                await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"progress": [done, total], "tries": 0}})
            if queued and done < total and await audio_paused(lid):
                raise AudioPaused()
        out = await audio_mod.render(sections, progress, PartCache(fid))
        path = await store_file(out["mp3"], "audio/mpeg", "mp3", f"audio/{fid}", ohash)
        old = (await audio_doc(lid, fid)).get("path")
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "ready", "path": path, "duration": out["duration"],
                                                                                  "chapters": out["chapters"], "made_at": now_iso(), "error": "", "tries": 0, "edited_after": False, "source": "gemini",
                                                                                  "live_kind": (await audio_doc(lid, fid)).get("kind", "briefing")},
                                                                         "$unset": {"resume_at": ""}})
        await db.audio_parts.delete_many({"flipbook_id": fid})
        await drop_old_audio(old, path)
    except audio_mod.QuotaError as e:
        logger.info("Audio for %s paused for the daily allowance: %s", fid, e)
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "waiting", "resume_at": next_allowance(), "error": "", "tries": 0}})
        await hold_for_allowance()
    except AudioPaused:
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "waiting", "resume_at": now_iso()}})
    except Exception as e:
        logger.warning("Audio for %s failed: %s", fid, str(e)[:300])  # some errors carry the whole file
        await audio_retry(lid, fid, e, "waiting")
    finally:
        AUDIO_RUNNING.discard(fid)


async def draft_for(lib: dict, item: dict, kind: str) -> list:
    import audio as audio_mod
    fid = item["flipbook_id"]
    pages = [{**p, "text": clean_page_text(p["text"])} async for p in db.pagetext.find({"flipbook_id": fid}, {"_id": 0}).sort("page", 1)]
    brand = await get_brand(lib["owner_hash"]) or {}
    firm = brand.get("name") or "the publisher"
    draft = audio_mod.draft_reading if kind == "reading" else audio_mod.draft_script
    return await draft(pages, firm=firm, short=firm_short(firm) or firm, title=lib["title"], issue=issue_name(item))


AUDIO_STEP = {"busy": False}


async def audio_queue_step() -> bool:
    """One piece of queued audio work: an issue already part voiced comes first, then the
    newest issue. Libraries whose queue is paused are left alone. Returns True when something ran."""
    if AUDIO_RUNNING or AUDIO_STEP["busy"]:
        return False
    AUDIO_STEP["busy"] = True
    try:
        return await _audio_queue_step()
    finally:
        AUDIO_STEP["busy"] = False


async def _audio_queue_step() -> bool:
    import audio as audio_mod
    due = [a async for a in db.audio.find({"status": {"$in": ["waiting", "queued"]}, "resume_at": {"$not": {"$gt": now_iso()}}}, {"_id": 0, "script": 0})]
    if not due:
        return False
    libs = {x["id"]: x async for x in db.libraries.find({"id": {"$in": list({a["library_id"] for a in due})}}, {"_id": 0})}
    due = [a for a in due if not libs.get(a["library_id"], {}).get("audio_paused")]
    if not due:
        return False
    items = {(lid, i["flipbook_id"]): i for lid, x in libs.items() for i in x.get("items", [])}
    due.sort(key=lambda a: (a["status"] == "waiting" and bool((a.get("progress") or [0])[0]),
                            (items.get((a["library_id"], a["flipbook_id"])) or {}).get("date") or ""), reverse=True)
    lid, fid = due[0]["library_id"], due[0]["flipbook_id"]
    lib, item = libs.get(lid), items.get((lid, fid))
    if not item:
        # the issue left the library: nothing more to make, and any audio it has stays as it was
        await db.audio.delete_one({"library_id": lid, "flipbook_id": fid, "path": {"$in": [None, ""]}})
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "ready"}, "$unset": {"resume_at": ""}})
        return True
    due = await audio_doc(lid, fid)
    if due["status"] == "waiting":
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "generating"}, "$unset": {"resume_at": ""}})
        await audio_job(lid, fid, lib["owner_hash"], due.get("script") or [], queued=True)
        return True
    try:
        sections = await draft_for(lib, item, due.get("kind") or "reading")
    except audio_mod.QuotaError:
        # no more drafting today; issues whose words are ready can still be voiced
        await db.audio.update_many({"status": "queued"}, {"$set": {"resume_at": next_allowance()}})
        return True
    except Exception as e:
        logger.warning("Audio words for %s failed: %s", fid, e)
        await audio_retry(lid, fid, e, "queued")
        return True
    if (await audio_doc(lid, fid)).get("status") != "queued":
        return True  # the queue was stopped, or someone took this issue over, while it was being drafted
    words = {"script": sections, "script_kind": due.get("kind") or "reading", "error": "", "tries": 0}
    if due.get("auto"):
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {**words, "status": "generating", "approved_at": now_iso(),
                                                                                  "approved_by": "queue", "progress": [0, len(sections)]}, "$unset": {"resume_at": ""}})
        if await audio_paused(lid):  # paused while it was being drafted
            await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "waiting", "resume_at": now_iso()}})
            return True
        await audio_job(lid, fid, lib["owner_hash"], sections, queued=True)
    else:
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {**words, "status": "draft", "updated_at": now_iso(), "for_review": True}, "$unset": {"resume_at": ""}})
    return True


async def audio_queue_loop() -> None:
    """Works through queued audio a piece at a time, and picks paused work up again once
    the daily allowance is back. Runs inside the API, so nothing else needs scheduling."""
    await asyncio.sleep(90)
    while True:
        try:
            while await audio_queue_step():
                await asyncio.sleep(5)
        except Exception as e:
            logger.warning("Audio queue: %s", e)
        await asyncio.sleep(900)


class AudioQueueIn(BaseModel):
    auto: bool = False
    flipbook_ids: List[str] = Field(default_factory=list, max_length=500)


class AudioPauseIn(BaseModel):
    paused: bool


@api.get("/libraries/{lid}/audio/queue")
async def audio_queue_get(lid: str, ohash: str = Depends(require_owner)):
    import audio as audio_mod
    lib = await owned_library(lid, ohash)
    docs = {a["flipbook_id"]: a async for a in db.audio.find({"library_id": lid}, {"_id": 0, "script": 0})}
    rows = []
    for it in lib.get("items", []):
        a = docs.get(it["flipbook_id"], {})
        rows.append({"flipbook_id": it["flipbook_id"], "label": it.get("label", ""), "status": a.get("status", "none"), "kind": a.get("kind", ""), "live_kind": live_audio_kind(a) if a.get("path") else "", "error": audio_mod.plain_reason(a.get("error", "")),
                     "has_audio": bool(a.get("path")), "resume_at": a.get("resume_at"), "auto": bool(a.get("auto")), "for_review": bool(a.get("for_review")),
                     "progress": a.get("progress")})
    return {"items": rows, "paused": bool(lib.get("audio_paused")), "paused_until": min([r["resume_at"] for r in rows if r["resume_at"]] or [None], key=lambda x: x or "")}


@api.put("/libraries/{lid}/audio/queue/pause")
async def audio_queue_pause(lid: str, body: AudioPauseIn, ohash: str = Depends(require_owner)):
    """Holds the queue until someone resumes it, for example before billing is switched on.
    The page being voiced is finished and kept; everything else stays in line."""
    await owned_library(lid, ohash)
    await db.libraries.update_one({"id": lid}, {"$set": {"audio_paused": body.paused}})
    if not body.paused:
        # an issue waiting after a fault is tried again now; one waiting for the allowance keeps waiting
        await db.audio.update_many({"library_id": lid, "status": {"$in": ["waiting", "queued"]}, "tries": {"$gt": 0}}, {"$set": {"tries": 0}, "$unset": {"resume_at": ""}})
        asyncio.create_task(audio_queue_kick())
    return await audio_queue_get(lid, ohash)


@api.post("/libraries/{lid}/audio/queue")
async def audio_queue_add(lid: str, body: AudioQueueIn, ohash: str = Depends(require_owner)):
    """Lines up a page-by-page reading for every chosen issue (by default, each issue with
    no reading yet). With auto, the reading is voiced as drafted; otherwise each draft
    waits in its issue for someone to check and approve. An issue that stopped part way
    goes on with the words and pages it already has."""
    lib = await owned_library(lid, ohash)
    ready = {b["id"] async for b in db.flipbooks.find({"id": {"$in": [i["flipbook_id"] for i in lib.get("items", [])]}, "status": "ready"}, {"id": 1})}
    docs = {a["flipbook_id"]: a async for a in db.audio.find({"library_id": lid}, {"_id": 0})}
    want = set(body.flipbook_ids)
    added = 0
    for it in lib.get("items", []):
        fid = it["flipbook_id"]
        a = docs.get(fid, {})
        if fid not in ready or (want and fid not in want):
            continue
        if a.get("status") in ("generating", "queued", "waiting"):
            continue
        if not want and ((a.get("path") and live_audio_kind(a) == "reading") or (a.get("status") == "draft" and a.get("kind") == "reading" and not a.get("stopped"))):
            # already read aloud, or a reading draft is waiting for someone here
            continue
        line = {"auto": body.auto, "queued_at": now_iso(), "error": "", "tries": 0}
        if a.get("path"):
            line["live_kind"] = live_audio_kind(a)
        if reading_words(a) and (a.get("stopped") or (a.get("status") == "failed" and a.get("approved_at"))):
            line["status"] = "waiting"  # these words were already cleared for voicing
        else:
            line.update(status="queued", kind="reading")
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": line, "$unset": {"resume_at": "", "stopped": ""}}, upsert=True)
        added += 1
    asyncio.create_task(audio_queue_kick())
    return {"added": added, **(await audio_queue_get(lid, ohash))}


@api.delete("/libraries/{lid}/audio/queue")
async def audio_queue_clear(lid: str, ohash: str = Depends(require_owner)):
    """Stops the queue for this library: queued issues go back to how they were, and paused
    ones keep their words as a draft."""
    await owned_library(lid, ohash)
    await db.audio.delete_many({"library_id": lid, "status": "queued", "path": {"$in": [None, ""]}, "script": {"$exists": False}})
    await db.audio.update_many({"library_id": lid, "status": "queued", "path": {"$nin": [None, ""]}}, {"$set": {"status": "ready"}, "$unset": {"resume_at": ""}})
    await db.audio.update_many({"library_id": lid, "status": "queued"}, {"$set": {"status": "draft"}, "$unset": {"resume_at": ""}})
    await db.audio.update_many({"library_id": lid, "status": "waiting"}, {"$set": {"status": "draft", "stopped": True}, "$unset": {"resume_at": ""}})
    return await audio_queue_get(lid, ohash)


async def audio_queue_kick() -> None:
    try:
        while await audio_queue_step():
            await asyncio.sleep(5)
    except Exception as e:
        logger.warning("Audio queue: %s", e)


@api.post("/libraries/{lid}/items/{fid}/audio/approve")
async def audio_approve(lid: str, fid: str, body: AudioScript, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    cur = await audio_doc(lid, fid)
    if cur.get("status") == "generating":
        return cur
    sections = [x.model_dump() for x in body.sections]
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "generating", "script": sections, "approved_at": now_iso(), "error": "", "progress": [0, len(sections)], "for_review": False},
                                                                     "$unset": {"resume_at": ""}}, upsert=True)
    asyncio.create_task(audio_job(lid, fid, ohash, sections))
    return await audio_doc(lid, fid)


AUDIO_TYPES = {"mp3": "audio/mpeg", "mpeg": "audio/mpeg", "m4a": "audio/mp4", "mp4": "audio/mp4", "aac": "audio/aac", "wav": "audio/wav", "wave": "audio/wav"}


class AudioChapter(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    page: int = Field(0, ge=0, le=2000)
    start: float = Field(0, ge=0, le=6 * 3600)


def clean_chapters(rows: list, duration: float) -> list:
    out = sorted(({"title": c["title"].strip(), "page": int(c.get("page", 0)), "start": round(float(c["start"]), 2)} for c in rows if str(c.get("title", "")).strip()), key=lambda c: c["start"])
    if duration:
        out = [c for c in out if c["start"] < duration]
    return out[:24]


async def drop_stored(paths: List[str]) -> None:
    """Removes files from storage for good, not only from the list: used for a client's material."""
    for path in paths:
        try:
            await asyncio.to_thread(store.delete_object, Bucket=S3_BUCKET, Key=path)
        except Exception as e:
            logger.warning("Couldn't delete %s from storage: %s", path, e)
        await db.files.update_one({"storage_path": path}, {"$set": {"is_deleted": True}})


async def drop_old_audio(old: str, new: str) -> None:
    if old and old != new:
        try:
            await asyncio.to_thread(store.delete_object, Bucket=S3_BUCKET, Key=old)
        except Exception:
            pass
        await db.files.update_one({"storage_path": old}, {"$set": {"is_deleted": True}})


@api.post("/libraries/{lid}/items/{fid}/audio/upload")
async def audio_upload(lid: str, fid: str, file: UploadFile = File(...), duration: float = Form(0), chapters: str = Form("[]"), ohash: str = Depends(require_owner)):
    """Your own recording (from a voice app or a microphone) published in place of the AI voice."""
    import audio as audio_mod
    lib = await owned_library(lid, ohash)
    if not any(i["flipbook_id"] == fid for i in lib.get("items", [])):
        raise HTTPException(status_code=404, detail="Issue not found")
    cur = await audio_doc(lid, fid)
    if cur.get("status") == "generating":
        raise HTTPException(status_code=409, detail="The AI voice is still making audio for this issue. Wait for it to finish, then upload.")
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in AUDIO_TYPES:
        raise HTTPException(status_code=400, detail="Upload an MP3, M4A, AAC or WAV file.")
    data = await file.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail=f"That file is over {MAX_AUDIO_BYTES // (1024 * 1024)} MB. Export it as MP3 at 64 to 128 kbps.")
    if len(data) < 2000:
        raise HTTPException(status_code=400, detail="That file looks empty.")
    ctype = AUDIO_TYPES[ext]
    if ctype == "audio/wav":
        try:
            data, secs = await asyncio.to_thread(audio_mod.wav_to_mp3, data)
        except audio_mod.AudioError as e:
            raise HTTPException(status_code=400, detail=str(e))
        ext, ctype, duration = "mp3", "audio/mpeg", secs
    try:
        rows = [AudioChapter(**c).model_dump() for c in json.loads(chapters or "[]")]
    except Exception:
        rows = []
    duration = max(0.0, min(float(duration or 0), 6 * 3600))
    path = await store_file(data, ctype, ext, f"audio/{fid}", ohash, name=file.filename or "")
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {
        "status": "ready", "source": "upload", "path": path, "duration": round(duration, 1), "chapters": clean_chapters(rows, duration),
        "made_at": now_iso(), "error": "", "edited_after": False, "file_name": file.filename or "", "live_kind": cur.get("kind", "briefing")},
        "$unset": {"resume_at": ""}}, upsert=True)
    await drop_old_audio(cur.get("path"), path)
    return await audio_doc(lid, fid)


@api.put("/libraries/{lid}/items/{fid}/audio/chapters")
async def audio_chapters(lid: str, fid: str, body: List[AudioChapter], ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    cur = await audio_doc(lid, fid)
    if not cur.get("path"):
        raise HTTPException(status_code=404, detail="There's no audio on this issue yet.")
    await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"chapters": clean_chapters([c.model_dump() for c in body], cur.get("duration", 0))}})
    return await audio_doc(lid, fid)


@api.delete("/libraries/{lid}/items/{fid}/audio")
async def audio_delete(lid: str, fid: str, keep_script: bool = False, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    cur = await audio_doc(lid, fid)
    if cur.get("status") == "generating":
        raise HTTPException(status_code=409, detail="The AI voice is still making audio for this issue. Wait for it to finish.")
    await drop_old_audio(cur.get("path"), "")
    if keep_script and cur.get("script"):
        await db.audio.update_one({"library_id": lid, "flipbook_id": fid}, {"$set": {"status": "draft", "path": "", "duration": 0, "chapters": [], "edited_after": False},
                                                                          "$unset": {"source": "", "file_name": ""}})
    else:
        await db.audio.delete_one({"library_id": lid, "flipbook_id": fid})
        await db.audio_parts.delete_many({"flipbook_id": fid})
    return {"ok": True}


# ---------------------------------------------------------------- Ask (AI answers from the pages)
class AskTurn(BaseModel):
    q: str = Field("", max_length=600)
    a: str = Field("", max_length=2400)


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    history: List[AskTurn] = Field(default_factory=list, max_length=6)
    flipbook_id: str = Field("", max_length=40)


ASK_PER_HOUR = int(os.environ.get("ASK_PER_HOUR", "20"))
ASK_PER_DAY = int(os.environ.get("ASK_PER_DAY", "400"))  # whole site: the daily total owners plan for, unless they set their own
ASK_ROOM = 3  # past the total readers carry on, up to this many times it, while the owner decides
ASK_RUNAWAY = 100  # an hour, for people with no monthly limit: stops a script, never a person


def firm_short(name: str) -> str:
    skip = re.compile(r"^(llp|ltd|limited|pvt|private|inc|co|company|and|&|the|of)$", re.I)
    words = [w for w in re.sub(r"[.,]", " ", name or "").split() if w and not skip.match(w) and w[0].isupper()]
    if not words:
        return ""
    return words[0] if len(words) == 1 else "".join(w[0] for w in words).upper()


def ask_total(lib: dict) -> int:
    return int(lib.get("ask_total") or ASK_PER_DAY)


async def asks_used(q: dict) -> int:
    """Questions that count towards a limit, including any an owner has since removed."""
    return await db.asks.count_documents(q) + await db.asks_removed.count_documents(q)


async def asked_today(lid: str) -> int:
    day = datetime.now(invites.IST).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc).isoformat()
    return await asks_used({"library_id": lid, "created_at": {"$gte": day}})


async def tell_ask(lib: dict, used_up: bool = False) -> None:
    """Owners hear when a busy day nears its total, reaches it, or when Google stops answering,
    so that what happens next is their decision."""
    total, day = ask_total(lib), datetime.now(invites.IST).date().isoformat()
    if used_up:
        ref, title = f"google:{day}", "Google has stopped answering Ask SDU for today"
        body = "The free plan or your spending limit there is used up. Readers can still search and write to you. To carry on today, turn on billing or raise the limit in Google AI Studio."
    else:
        n = await asked_today(lib["id"])
        if n < total * 0.8:
            return
        full = n >= total
        ref = f"{'full' if full else 'near'}:{total}:{day}"
        title = f"Ask SDU has reached your {total:,} questions for today" if full else f"Ask SDU is busy: {n:,} of {total:,} questions today"
        body = f"Readers can carry on up to {total * ASK_ROOM:,} today. Open this to raise the total." if full else "Nobody is stopped. Open this to raise the total if you expect more."
    ws = lib["owner_hash"][3:]
    await tell(ws, await owners_of(ws), "ask", ref, title, body, f"/libraries/{lib['id']}?tab=settings", lib["id"])


class AskTotalIn(BaseModel):
    total: int = Field(ge=10, le=20000)


@api.get("/libraries/{lid}/ask-total")
async def ask_total_view(lid: str, authorization: Optional[str] = Header(None)):
    lib, _, _ = await invite_admin(lid, authorization, owner=True)
    day = datetime.now(invites.IST).date().isoformat()
    stopped = bool(await db.notices.find_one({"library_id": lid, "kind": "ask", "ref": f"google:{day}"}, {"_id": 1}))
    return {"total": ask_total(lib), "today": await asked_today(lid), "stops_at": ask_total(lib) * ASK_ROOM, "google_stopped": stopped}


@api.put("/libraries/{lid}/ask-total")
async def ask_total_set(lid: str, body: AskTotalIn, authorization: Optional[str] = Header(None)):
    await invite_admin(lid, authorization, owner=True)
    await db.libraries.update_one({"id": lid}, {"$set": {"ask_total": body.total}})
    return await ask_total_view(lid, authorization)


@api.post("/public/libraries/{slug}/ask")
async def ask_library(slug: str, body: AskIn, request: Request, background: BackgroundTasks, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    rd = read_reader(x_reader)
    sid = rd["sid"] if rd and rd.get("lib") == lib["id"] else None
    who = await db.subscribers.find_one({"library_id": lib["id"], "id": sid}, {"_id": 0, "id": 1, "industry": 1, "industries": 1, "invite_role": 1, "personal": 1,
                                                                                      "sessions_from": 1, "proven_from": 1}) if sid else None
    plan = await workspace_plan(lib["owner_hash"])
    if not plan.get("ai_search") or not ask_mod.key():
        raise HTTPException(status_code=503, detail="Ask isn't available on this library.")
    # the leadership group (signed in themselves, not a typed address) and the owner ask freely
    free = bool(who and who.get("invite_role") == "leader" and rd.get("own", True) is not False) or await is_owner(lib, authorization)
    # Every question costs money, so asking is for registered readers, signed in themselves (the same
    # rule as My desk and comments), and for the team, whether or not past issues are open to all.
    ses = session_of(rd, who)
    if not free and not (ses and ses["own"]) and not await is_colleague(lib, authorization):
        raise HTTPException(status_code=401, detail="ask_register")
    left = None
    if lib.get("invite_only") and who is not None and not free:
        since, opens = invites.ask_window(lib)
        left = invites.ask_allowance(lib, who) - await asks_used({"library_id": lib["id"], "sid": sid, "created_at": {"$gte": since}})
        if left <= 0:
            raise HTTPException(status_code=429, detail=f"You've asked your questions for this month. Ask again from {opens.day} {opens:%B}. Until then, search covers every issue, and our team is happy to hear from you.")
    if not free and await asked_today(lib["id"]) >= ask_total(lib) * ASK_ROOM:
        raise HTTPException(status_code=429, detail=ask_mod.RESTING)
    if await over_limit(f"ask:{sid or client_ip(request)}", ASK_RUNAWAY if free else ASK_PER_HOUR, 3600):  # a whole office can share one address
        raise HTTPException(status_code=429, detail="Let's pause here for a little while. You can keep searching every issue in the meantime.")

    data = await library_pages(slug)
    if "ask_index" not in data:
        data["ask_index"] = await asyncio.to_thread(ask_mod.build_index, data["pages"])
    q = body.question.strip()
    recent = " ".join(t.q for t in body.history[-1:])
    named = ask_mod.named_issues(q, data["meta"], body.flipbook_id or None)
    if named:
        pages = ask_mod.issue_pages(data["pages"], named, q, data["ask_index"], data["meta"])
    else:
        pages = ask_mod.retrieve(data["ask_index"], q, data["meta"], boost_issue=body.flipbook_id or None)
    if not named and len(pages) < 3 and recent:
        more = ask_mod.retrieve(data["ask_index"], f"{q} {recent}", data["meta"], boost_issue=body.flipbook_id or None)
        pages += [p for p in more if p not in pages][: 8 - len(pages)]
    brand = await get_brand(lib["owner_hash"]) or {}
    firm = brand.get("name") or "the publisher"
    try:
        out = await ask_mod.ask(question=q, history=[t.model_dump() for t in body.history], pages=pages, meta=data["meta"],
                                firm=firm, short=firm_short(firm) or firm, title=lib["title"],
                                extra=personal.industry_note(personal.industries_of(who or {})))
    except ask_mod.AskError as e:
        if e.used_up:
            await tell_ask(lib, used_up=True)  # not in the background: an error reply drops those tasks
        raise HTTPException(status_code=e.status, detail=e.message)
    sources = []
    for n in dict.fromkeys(out["sources"]):
        if 1 <= n <= len(pages):
            p = pages[n - 1]
            m = data["meta"].get(p["flipbook_id"], {})
            sources.append({"n": n, "flipbook_id": p["flipbook_id"], "page": p["page"], "label": m.get("label", ""), "kind": m.get("kind", ""), "special": bool(m.get("special"))})
    if not out["covered"]:
        sources = []
    await db.asks.insert_one({"id": uuid.uuid4().hex[:12], "library_id": lib["id"], "question": q, "answer": out["answer"],
                              "covered": out["covered"], "handover": out["handover"], "sources": [[s["flipbook_id"], s["page"]] for s in sources],
                              "model": out.get("model"), "follow_up": bool(body.history), "created_at": now_iso(),
                              **({"sid": sid} if who is not None else {})})
    background.add_task(tell_ask, lib)
    return {"answer": out["answer"], "sources": sources, "covered": out["covered"], "handover": out["handover"], **({"left": left - 1} if left is not None else {})}


@api.get("/libraries/{lid}/questions")
async def library_questions(lid: str, ohash: str = Depends(require_owner)):
    await owned_library(lid, ohash)
    return await db.asks.find({"library_id": lid}, {"_id": 0}).sort("created_at", -1).to_list(200)


class QuestionRemove(BaseModel):
    question: str = Field(min_length=1, max_length=2000)


@api.post("/libraries/{lid}/questions/remove")
async def remove_question(lid: str, body: QuestionRemove, authorization: Optional[str] = Header(None)):
    """An owner clears a question for good, every time it was asked in the same words, since the
    dashboard shows those as one. The question and its answer are deleted, which takes them out of
    every list and count. Only when it was asked, and by whom, is noted in asks_removed, so nobody
    gets their monthly or daily questions back. An answer a reader kept on their own desk stays theirs."""
    await invite_admin(lid, authorization, owner=True)
    k = ask_key(body.question)
    rows = [a async for a in db.asks.find({"library_id": lid}, {"_id": 1, "sid": 1, "question": 1, "created_at": 1}) if ask_key(a["question"]) == k]
    if not rows:
        raise HTTPException(status_code=404, detail="That question is no longer there.")
    await db.asks_removed.insert_many([{"library_id": lid, "created_at": a["created_at"], **({"sid": a["sid"]} if a.get("sid") else {})} for a in rows])
    await db.asks.delete_many({"_id": {"$in": [a["_id"] for a in rows]}})
    # the same question sent along with a request to talk to the firm
    async for s in db.subscribers.find({"library_id": lid, "transcript.0": {"$exists": True}}, {"_id": 0, "id": 1, "transcript": 1}):
        kept = [t for t in s["transcript"] if ask_key(t.get("q", "")) != k]
        if len(kept) < len(s["transcript"]):
            await db.subscribers.update_one({"library_id": lid, "id": s["id"]}, {"$set": {"transcript": kept}})
    # themes drafted since it was first asked may repeat it: they are drafted again on request
    cleared = await db.briefs.update_one({"library_id": lid, "themes.0": {"$exists": True}, "made_at": {"$gte": min(a["created_at"] for a in rows)}},
                                         {"$set": {"themes": [], "made_at": ""}})
    return {"removed": len(rows), "themes_cleared": bool(cleared.modified_count)}


@api.get("/public/libraries/{slug}/page")
async def public_page_data(slug: str, flipbook_id: str, page: int, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    """Word boxes (for highlighting search terms) and paragraphs (for Read as text)."""
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "items": 1, "owner_hash": 1})
    if not lib or flipbook_id not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Not found")
    if optional_owner(authorization) != lib["owner_hash"] and await gate_for(flipbook_id, x_reader, authorization):
        raise HTTPException(status_code=401, detail="archive_gate")
    doc = await db.pagewords.find_one({"flipbook_id": flipbook_id, "page": page}, {"_id": 0, "t": 1, "b": 1, "p": 1})
    if doc:
        return {"words": doc.get("t", []), "boxes": doc.get("b", []), "paras": doc.get("p", [])}
    t = await db.pagetext.find_one({"flipbook_id": flipbook_id, "page": page}, {"_id": 0, "text": 1})
    return {"words": [], "boxes": [], "paras": [clean_page_text(t["text"])] if t else []}


# Re-creating older issues at the sharper size. Run on demand from the dashboard, one issue
# at a time: each issue costs one download of its PDF, and readers then fetch new images.
refresh_state: Dict[str, dict] = {}


async def refresh_issue(fb: dict) -> None:
    fid, ohash = fb["id"], fb["owner_hash"]
    local = CACHE_DIR / f"refresh-{fid}.pdf"
    try:
        await asyncio.to_thread(download_to, fb["pdf_path"], local)
        doc = await asyncio.to_thread(fitz.open, str(local))
        pages, thumbs = [], []
        try:
            for i in range(doc.page_count):
                img, th = await save_page_data(fid, i, doc[i])
                pages.append(await store_file(img, "image/jpeg", "jpg", f"pages/{fid}", ohash))
                thumbs.append(await store_file(th, "image/jpeg", "jpg", f"pages/{fid}", ohash))
        finally:
            doc.close()
        old = [p for p in (fb.get("pages") or []) + (fb.get("thumbs") or []) if p not in pages and p not in thumbs]
        await db.flipbooks.update_one({"id": fid}, {"$set": {"pages": pages, "thumbs": thumbs, "render_v": RENDER_V, "updated_at": now_iso()}})
        # old images: deleting is free on Backblaze; readers with the old pages cached just reload
        for p in old:
            try:
                await asyncio.to_thread(store.delete_object, Bucket=S3_BUCKET, Key=p)
            except Exception:
                pass
            await db.files.update_one({"storage_path": p}, {"$set": {"is_deleted": True}})
    finally:
        local.unlink(missing_ok=True)
        fitz.TOOLS.store_shrink(100)
        gc.collect()


async def refresh_job(lid: str, ids: List[str]) -> None:
    st = refresh_state[lid]
    for fid in ids:
        fb = await db.flipbooks.find_one({"id": fid, "is_deleted": False, "status": "ready"}, {"_id": 0})
        if fb and fb.get("pdf_path") and fb.get("render_v", 1) < RENDER_V:
            async with convert_lock:
                try:
                    await refresh_issue(fb)
                except Exception as e:
                    logger.warning("Refresh of %s failed: %s", fid, e)
                    st["failed"] += 1
        st["done"] += 1
        await asyncio.sleep(1)
    st["running"] = False
    lib = await db.libraries.find_one({"id": lid}, {"_id": 0, "slug": 1})
    if lib:
        search_cache.pop(lib["slug"], None)


@api.get("/libraries/{lid}/refresh")
async def refresh_status(lid: str, ohash: str = Depends(require_owner)):
    lib = await owned_library(lid, ohash)
    ids = [i["flipbook_id"] for i in lib.get("items", [])]
    left = await db.flipbooks.count_documents({"id": {"$in": ids}, "is_deleted": False, "status": "ready", "pdf_path": {"$exists": True}, "render_v": {"$not": {"$gte": RENDER_V}}})
    return {"pending": left, **refresh_state.get(lid, {"running": False, "done": 0, "total": 0, "failed": 0})}


@api.post("/libraries/{lid}/refresh")
async def refresh_start(lid: str, limit: int = 10, ohash: str = Depends(require_owner)):
    lib = await owned_library(lid, ohash)
    if refresh_state.get(lid, {}).get("running"):
        return await refresh_status(lid, ohash)
    ids = [i["flipbook_id"] for i in sort_items(lib.get("items", []))]
    todo = [b["id"] async for b in db.flipbooks.find({"id": {"$in": ids}, "is_deleted": False, "status": "ready", "pdf_path": {"$exists": True}, "render_v": {"$not": {"$gte": RENDER_V}}}, {"_id": 0, "id": 1})]
    todo = sorted(todo, key=ids.index)[:max(1, min(limit, 40))]  # newest issues first
    refresh_state[lid] = {"running": bool(todo), "done": 0, "total": len(todo), "failed": 0}
    if todo:
        asyncio.create_task(refresh_job(lid, todo))
    return await refresh_status(lid, ohash)


# ---------------------------------------------------------------- video Spots
# Short videos the team uploads (reels cut from a podcast, a partner explaining a change).
# The file goes up through /media first; this keeps its details and where it sits in Spots.

class ReelIn(BaseModel):
    video: str = Field(..., min_length=5, max_length=300)
    poster: str = Field("", max_length=300)
    title: str = Field(..., min_length=2, max_length=140)
    caption: str = Field("", max_length=600)
    duration: float = Field(0, ge=0, le=60 * 30)
    width: int = Field(0, ge=0, le=10000)
    height: int = Field(0, ge=0, le=10000)
    flipbook_id: str = Field("", max_length=80)
    page: int = Field(0, ge=0, le=2000)


class ReelEdit(BaseModel):
    title: Optional[str] = Field(None, min_length=2, max_length=140)
    caption: Optional[str] = Field(None, max_length=600)
    hidden: Optional[bool] = None
    flipbook_id: Optional[str] = Field(None, max_length=80)
    page: Optional[int] = Field(None, ge=0, le=2000)
    pinned: Optional[bool] = None


async def own_file(path: str, ohash: str, prefix: str) -> None:
    if not path:
        return
    rec = await db.files.find_one({"storage_path": path, "is_deleted": False}, {"_id": 0, "owner_hash": 1, "content_type": 1})
    if not rec or rec["owner_hash"] != ohash or not (rec.get("content_type") or "").startswith(prefix):
        raise HTTPException(status_code=400, detail="That file wasn't uploaded here")


def reel_view(r: dict) -> dict:
    return {k: r.get(k) for k in ("id", "video", "poster", "title", "caption", "duration", "width", "height", "flipbook_id", "page", "hidden", "pinned", "created_at")}


@api.get("/libraries/{lid}/reels")
async def list_reels(lid: str, ohash: str = Depends(require_manager)):
    await owned_library(lid, ohash)
    rows = await db.reels.find({"lid": lid, "deleted": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).to_list(500)
    return [reel_view(x) for x in rows]


@api.post("/libraries/{lid}/reels")
async def add_reel(lid: str, body: ReelIn, ohash: str = Depends(require_manager)):
    lib = await owned_library(lid, ohash)
    await own_file(body.video, ohash, "video/")
    await own_file(body.poster, ohash, "image/")
    if body.flipbook_id and body.flipbook_id not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=400, detail="That issue isn't in this library")
    doc = {"id": str(uuid.uuid4()), "lid": lid, "slug": lib["slug"], **body.model_dump(), "hidden": False, "pinned": False, "created_at": now_iso()}
    await db.reels.insert_one(dict(doc))
    reels_cache.pop(lib["slug"], None)
    return reel_view(doc)


@api.put("/libraries/{lid}/reels/{rid}")
async def edit_reel(lid: str, rid: str, body: ReelEdit, ohash: str = Depends(require_manager)):
    lib = await owned_library(lid, ohash)
    ch = {k: v for k, v in body.model_dump().items() if v is not None}
    if ch.get("flipbook_id") and ch["flipbook_id"] not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=400, detail="That issue isn't in this library")
    res = await db.reels.find_one_and_update({"id": rid, "lid": lid, "deleted": {"$ne": True}}, {"$set": ch}, projection={"_id": 0}, return_document=True)
    if not res:
        raise HTTPException(status_code=404, detail="Video not found")
    reels_cache.pop(lib["slug"], None)
    return reel_view(res)


@api.delete("/libraries/{lid}/reels/{rid}")
async def delete_reel(lid: str, rid: str, ohash: str = Depends(require_manager)):
    lib = await owned_library(lid, ohash)
    r = await db.reels.find_one_and_update({"id": rid, "lid": lid}, {"$set": {"deleted": True}}, projection={"_id": 0})
    if r:
        await db.files.update_many({"storage_path": {"$in": [r.get("video"), r.get("poster")]}}, {"$set": {"is_deleted": True}})
    reels_cache.pop(lib["slug"], None)
    return {"ok": True}


reels_cache: dict = {}


@api.get("/public/libraries/{slug}/reels")
async def public_reels(slug: str):
    hit = reels_cache.get(slug)
    if hit and time.monotonic() - hit[0] < LIBRARY_TTL:
        return hit[1]
    rows = await db.reels.find({"slug": slug, "deleted": {"$ne": True}, "hidden": {"$ne": True}}, {"_id": 0}).sort([("pinned", -1), ("created_at", -1)]).to_list(60)
    out = [reel_view(x) for x in rows]
    reels_cache[slug] = (time.monotonic(), out)
    return out


# ---------------------------------------------------------------- what readers are drawn to
# Readers see a word on an update that earned it ("Trending", "Saved by readers"), never a
# number; the rules are in signals.py. The numbers are for managers. One record per update per
# reader: a Spot, or a page that stayed open a few seconds. The team's own reading is left out.
SIGNALS_TTL = 300
signals_cache: Dict[tuple, tuple] = {}


class PulseItem(BaseModel):
    flipbook_id: str = Field("", max_length=80)
    page: int = Field(0, ge=0, le=5000)
    reel: str = Field("", max_length=80)


class PulseIn(BaseModel):
    visitor: str = Field(pattern=r"^[a-f0-9]{16,64}$")
    items: List[PulseItem] = Field(min_length=1, max_length=2)


async def note_team_device(ohash: str, visitor: str) -> None:
    """A browser a colleague has signed in on: its reading stays out of the labels, signed in or not."""
    try:
        await db.team_devices.update_one({"owner_hash": ohash, "visitor": visitor}, {"$setOnInsert": {"at": now_iso()}}, upsert=True)
    except DuplicateKeyError:
        pass


@api.post("/public/libraries/{slug}/pulse")
async def pulse(slug: str, body: PulseIn, request: Request, x_reader: Optional[str] = Header(None), authorization: Optional[str] = Header(None)):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1, "items.flipbook_id": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if optional_owner(authorization) == lib["owner_hash"]:
        await note_team_device(lib["owner_hash"], body.visitor)
        return {"ok": True}
    if await over_limit(f"pulse:{client_ip(request)}", 1000, 3600):
        return {"ok": True}
    rd = read_reader(x_reader)
    upd = {"last": now_iso()}
    if rd and rd.get("lib") == lib["id"]:
        upd["sid"] = rd["sid"]
    ours = {i["flipbook_id"] for i in lib.get("items", [])}
    for it in body.items:
        if it.reel:
            if not await db.reels.find_one({"id": it.reel, "lid": lib["id"], "deleted": {"$ne": True}}, {"_id": 1}):
                continue
            key = f"v:{it.reel}"
        elif it.flipbook_id in ours and it.page > 0:  # everyone sees the cover, so it says nothing
            if not await db.flipbooks.find_one({"id": it.flipbook_id, "page_count": {"$gt": it.page}}, {"_id": 1}):
                continue
            key = f"{it.flipbook_id}:{it.page}"
        else:
            continue
        try:
            await db.pulse.update_one({"library_id": lib["id"], "key": key, "visitor": body.visitor}, {"$set": upd, "$setOnInsert": {"first": now_iso()}}, upsert=True)
        except DuplicateKeyError:
            pass
    return {"ok": True}


async def signal_sets(lib: dict) -> dict:
    """The different readers behind each label, with the team taken out."""
    lid, ids = lib["id"], [i["flipbook_id"] for i in lib.get("items", [])]
    since = (datetime.now(timezone.utc) - timedelta(days=signals.DAYS)).isoformat()
    team_v = {t["visitor"] async for t in db.team_devices.find({"owner_hash": lib["owner_hash"]}, {"_id": 0, "visitor": 1})}
    uids = [m["user_id"] async for m in db.members.find({"workspace_id": lib["owner_hash"].split(":", 1)[-1]}, {"_id": 0, "user_id": 1})]
    emails = {(u.get("email") or "").lower() async for u in db.users.find({"id": {"$in": uids}}, {"_id": 0, "email": 1})}
    domains = tuple("@" + d for d in TEAM_DOMAINS)
    team_s = set()
    async for x in db.subscribers.find({"library_id": lid}, {"_id": 0, "id": 1, "email": 1}):
        email = (x.get("email") or "").lower()
        if email in emails or email.endswith(domains):
            team_s.add(x["id"])
    # a device a colleague reads on as a reader counts as the team's too
    async for p in db.pulse.find({"library_id": lid, "sid": {"$in": list(team_s)}}, {"_id": 0, "visitor": 1}):
        team_v.add(p["visitor"])
    out = {k: {} for k in ("pages", "reels", "saved_pages", "saved_reels", "issues", "useful")}
    async for p in db.pulse.find({"library_id": lid, "last": {"$gte": since}}, {"_id": 0, "key": 1, "visitor": 1, "sid": 1}):
        if p["visitor"] in team_v or p.get("sid") in team_s:
            continue
        kind, key = ("reels", p["key"][2:]) if p["key"].startswith("v:") else ("pages", p["key"])
        who = p.get("sid") or p["visitor"]  # one person on two devices is one person once signed in
        out[kind].setdefault(key, set()).add(who)
        if kind == "pages":
            out["issues"].setdefault(key.rsplit(":", 1)[0], set()).add(who)
    reels = {(r.get("flipbook_id"), r["title"]): r["id"] async for r in db.reels.find({"lid": lid, "deleted": {"$ne": True}}, {"_id": 0, "id": 1, "title": 1, "flipbook_id": 1})}
    async for d in db.desk.find({"library_id": lid, "kind": {"$in": ["card", "page"]}}, {"_id": 0, "sid": 1, "kind": 1, "flipbook_id": 1, "page": 1, "title": 1}):
        if d["sid"] in team_s:
            continue
        rid = reels.get((d.get("flipbook_id"), d.get("title"))) if d["kind"] == "card" else None
        if rid:
            out["saved_reels"].setdefault(rid, set()).add(d["sid"])
        elif d.get("page"):
            out["saved_pages"].setdefault(f"{d['flipbook_id']}:{d['page']}", set()).add(d["sid"])
    async for r in db.reactions.find({"flipbook_id": {"$in": ids}}, {"_id": 0, "flipbook_id": 1, "visitor": 1}):
        if r["visitor"] not in team_v:
            out["useful"].setdefault(r["flipbook_id"], set()).add(r["visitor"])
    return out


@api.get("/public/libraries/{slug}/signals")
async def public_signals(slug: str):
    key = (id(db), slug)
    hit = signals_cache.get(key)
    if hit and time.monotonic() - hit[0] < SIGNALS_TTL:
        return hit[1]
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    s = await signal_sets(lib)
    # the newest issue is always the most opened, so only an older one can be "Trending"
    newest = await public_fid_of(lib)
    older = {k: v for k, v in s["issues"].items() if k != newest}
    out = {"pages": signals.labels(s["pages"], s["saved_pages"], "saved", signals.SAVED_READERS),
           "reels": signals.labels(s["reels"], s["saved_reels"], "saved", signals.SAVED_READERS),
           "issues": signals.labels(older, s["useful"], "useful", signals.USEFUL_READERS)}
    signals_cache[key] = (time.monotonic(), out)
    return out


@api.get("/libraries/{lid}/signals")
async def library_signals(lid: str, ohash: str = Depends(require_manager)):
    """The numbers behind the labels, for managers. Saves show from three readers up: what
    one person keeps on their desk is private to them."""
    lib = await owned_library(lid, ohash)
    s = await signal_sets(lib)
    n = lambda d, floor=1: {k: len(v) for k, v in d.items() if len(v) >= floor}
    return {"days": signals.DAYS, "pages": n(s["pages"]), "reels": n(s["reels"]), "issues": n(s["issues"]), "useful": n(s["useful"]),
            "saved_pages": n(s["saved_pages"], signals.SAVED_READERS), "saved_reels": n(s["saved_reels"], signals.SAVED_READERS)}


# Videos are large and read in many small ranges. Where the files sit in a bucket, readers
# fetch them from the bucket directly through a short-lived signed link, so a few people
# watching at once don't queue behind the API (which tops out near 20 requests a second).
VIDEO_DIRECT = os.environ.get("VIDEO_DIRECT", "1") != "0"


def signed_video_url(path: str) -> Optional[str]:
    if not (VIDEO_DIRECT and S3_ENDPOINT):
        return None
    try:
        return store.generate_presigned_url("get_object", Params={"Bucket": S3_BUCKET, "Key": path}, ExpiresIn=6 * 3600)
    except Exception:
        return None


@api.get("/files/{path:path}")
async def serve_file(path: str, request: Request):
    record = await db.files.find_one({"storage_path": path, "is_deleted": False}, {"_id": 0})
    if not record or record.get("private"):
        raise HTTPException(status_code=404, detail="File not found")
    if (record.get("content_type") or "").startswith("video/"):
        url = signed_video_url(path)
        if url:
            return Response(status_code=307, headers={"Location": url, "Cache-Control": "private, max-age=3000"})
    local = CACHE_DIR / hashlib.sha1(path.encode()).hexdigest()
    if not local.exists():
        await asyncio.to_thread(download_to, path, local)
    size = local.stat().st_size
    ctype = record["content_type"]
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"}
    if ctype == "image/svg+xml":
        headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'"
    rng = request.headers.get("range")
    m = re.match(r"bytes=(\d*)-(\d*)", rng or "")
    if not m or (not m.group(1) and not m.group(2)):
        return FileResponse(local, media_type=ctype, headers=headers)
    if m.group(1):
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) else size - 1
    else:
        start, end = max(size - int(m.group(2)), 0), size - 1
    end = min(end, size - 1)
    if start > end:
        raise HTTPException(status_code=416, detail="Range not satisfiable")

    def chunks():
        with open(local, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                buf = f.read(min(1024 * 512, left))
                if not buf:
                    break
                left -= len(buf)
                yield buf

    headers.update({"Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(end - start + 1)})
    return StreamingResponse(chunks(), status_code=206, media_type=ctype, headers=headers)


# ---------------------------------------------------------------- reading by invitation
# The rules are in invites.py. Colleagues pass codes on; clients get a personal link from the
# dashboard and never a code to hunt for. Nothing is emailed: whoever invites sends the message.
REGISTER_TRIES = 100  # wrong passwords an hour from one address, which can be a whole office
CODE_TRIES = 300      # wrong codes: with 31^8 of them, guessing stays hopeless at this rate
INVITE_TEXT = "That code isn't working. It may have been used already or run out. Ask the person who gave it to you, or anyone at {firm}, for a new one."


async def tries(key: str, window_s: int = 3600) -> int:
    return await db.hits.count_documents({"k": key, "at": {"$gt": datetime.now(timezone.utc) - timedelta(seconds=window_s)}})


async def failed_try(key: str) -> None:
    await db.hits.insert_one({"k": key, "at": datetime.now(timezone.utc)})


def is_ours(email: str) -> bool:
    return (email or "").lower().endswith(tuple("@" + d for d in TEAM_DOMAINS))


async def invite_text(lib: dict) -> str:
    return INVITE_TEXT.format(firm=firm_short((await get_brand(lib["owner_hash"]) or {}).get("name", "")) or "the firm")


async def colleagues_text(lib: dict) -> str:
    firm = firm_short((await get_brand(lib["owner_hash"]) or {}).get("name", "")) or "our"
    return f"This invitation is for {firm} colleagues only and works with an email at {TEAM_DOMAINS[0] if TEAM_DOMAINS else 'the firm'}. If you're not a colleague, please ask for an invitation of your own below."


async def find_invite(lib: dict, code: str, email: str, ip: str, sub: Optional[dict] = None) -> dict:
    """The open invitation behind a code, for this address, or a clear reason why not."""
    if not code.strip():
        raise HTTPException(status_code=403, detail="Please enter your invitation code.")
    key = f"invite:{ip}"
    if await tries(key) >= CODE_TRIES:
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    inv = await db.invites.find_one({"code": invites.tidy(code), "library_id": lib["id"]}, {"_id": 0})
    if not inv or inv["kind"] == "lead" or invites.state(inv, lib) != "open":  # a leader's link only sets their own password
        await failed_try(key)
        raise HTTPException(status_code=403, detail=await invite_text(lib))
    if inv["kind"] != "guest" and invites.settings(lib)["colleagues_only"] and not is_ours(email):
        raise HTTPException(status_code=403, detail=await colleagues_text(lib))
    if (sub or {}).get("access_off") and inv["kind"] == "member":  # only the firm lets back in someone it stopped
        raise HTTPException(status_code=403, detail=await invite_text(lib))
    return inv


async def lead_waiting(lib: dict, email: str) -> bool:
    """A leader's place is kept for whoever holds their personal link: typing their address isn't enough."""
    rows = await db.invites.find({"library_id": lib["id"], "kind": "lead", "for_email": email, "used_by": None, "revoked": {"$ne": True}}, {"_id": 0}).to_list(5)
    if not rows:
        return False
    full = await db.libraries.find_one({"id": lib["id"]}, {"_id": 0, "invite_only": 1, "invite_since": 1, "invites": 1})
    return any(invites.state(r, full) == "open" for r in rows)


async def claim_invite(inv: dict, sid: str) -> None:
    """One code, one person, even when two people press at the same moment."""
    res = await db.invites.update_one({"id": inv["id"], "used_by": None, "revoked": {"$ne": True}}, {"$set": {"used_by": sid, "used_at": now_iso(), "devices": 1}})
    if not res.modified_count:
        raise HTTPException(status_code=403, detail="Someone has just used that code. Please ask for a new one.")


def joined_by(inv: dict) -> dict:
    return {**sessions_restart(), "invited_at": now_iso(), "invited_by": inv.get("by_sid") or f"u:{inv.get('by_uid', '')}", "access_off": False,
            "round": inv.get("round", 1), "guest": inv["kind"] == "guest", **({"invite_role": "leader"} if inv.get("leader") else {})}


async def mint(lib: dict, n: int, kind: str, **extra) -> List[dict]:
    rows = [{"id": uuid.uuid4().hex[:12], "library_id": lib["id"], "code": invites.new_code(), "kind": kind, "created_at": now_iso(), "used_by": None, **extra} for _ in range(n)]
    if rows:
        await db.invites.insert_many([dict(r) for r in rows])
    return rows


async def give_codes(lib: dict, sub: dict, role: str) -> int:
    """Codes for a colleague to pass on, topped up to their share. Clients are not asked to recruit."""
    if sub.get("guest"):
        return 0
    role = "leader" if sub.get("invite_role") == "leader" else role
    want = invites.settings(lib)[role]
    rows = await db.invites.find({"library_id": lib["id"], "by_sid": sub["id"], "revoked": {"$ne": True}}, {"_id": 0}).to_list(500)
    n = max(0, want - len(rows))
    await mint(lib, n, "member", by_sid=sub["id"], round=int(sub.get("round") or 0) + 1)
    return n


async def reader_badges(lid: str, sids: List[str]) -> Dict[str, List[str]]:
    """Small badges for colleagues reading as readers. Words only; none for clients."""
    lib = await db.libraries.find_one({"id": lid}, {"_id": 0, "invite_only": 1, "invite_since": 1, "invites": 1})
    if not sids or not (lib or {}).get("invite_since"):
        return {}
    subs = [x async for x in db.subscribers.find({"library_id": lid, "id": {"$in": sids}}, {"_id": 0, "id": 1, "email": 1, "created_at": 1, "invited_at": 1, "guest": 1}) if is_ours(x.get("email", "")) and not x.get("guest")]
    ids = [x["id"] for x in subs]
    joined: Dict[str, int] = {}
    async for r in db.invites.find({"library_id": lid, "by_sid": {"$in": ids}, "used_by": {"$ne": None}}, {"_id": 0, "by_sid": 1}):
        joined[r["by_sid"]] = joined.get(r["by_sid"], 0) + 1
    helped: Dict[str, set] = {}
    async for c in db.comments.find({"library_id": lid, "sid": {"$in": ids}, "status": "live"}, {"_id": 0, "sid": 1, "helpful_by": 1}):
        helped.setdefault(c["sid"], set()).update(c.get("helpful_by", []))
    return {x["id"]: b for x in subs if (b := invites.badges(lib, x, joined.get(x["id"], 0), len(helped.get(x["id"], ()))))}


async def invite_lib(slug: str) -> dict:
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    return lib


@api.get("/public/libraries/{slug}/invite/{code}")
async def invite_look(slug: str, code: str, request: Request):
    """Who a link is for, so the welcome page can greet them. Looking doesn't use the code up."""
    lib = await invite_lib(slug)
    key = f"invite:{client_ip(request)}"
    if await tries(key) >= CODE_TRIES:
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    inv = await db.invites.find_one({"code": invites.tidy(code), "library_id": lib["id"]}, {"_id": 0})
    st = invites.state(inv, lib) if inv else "expired"
    if inv and inv["kind"] == "lead" and st in ("open", "used"):
        sub = await db.subscribers.find_one({"id": inv["used_by"]}, {"_id": 0, "name": 1, "email": 1}) if st == "used" else {"name": inv["for_name"], "email": inv["for_email"]}
        if sub:  # opened again later, the same link leads to signing in
            return {"code": invites.pretty(inv["code"]), "lead": True, "done": st == "used", "name": sub["name"], "email": sub["email"]}
        st = "expired"
    if inv and inv["kind"] == "guest" and st == "used" and inv.get("devices", 1) < invites.GUEST_DEVICES:
        st = "open"
    if st != "open":
        await failed_try(key)
        raise HTTPException(status_code=404, detail=await invite_text(lib))
    guest = inv["kind"] == "guest"
    by = ""
    if inv.get("by_sid"):
        by = ((await db.subscribers.find_one({"id": inv["by_sid"]}, {"_id": 0, "name": 1})) or {}).get("name", "")
    elif inv.get("by_uid"):
        by = ((await db.users.find_one({"id": inv["by_uid"]}, {"_id": 0, "name": 1})) or {}).get("name", "")
    return {"code": invites.pretty(inv["code"]), "guest": guest, "name": inv.get("for_name", "") if guest else "", "by": by}


@api.post("/public/libraries/{slug}/invite/{code}/open")
async def invite_open(slug: str, code: str, request: Request):
    """A client's personal invitation: one tap and they are reading, with nothing to fill in.
    It opens on a few devices, and stops once they have a password of their own."""
    lib = await invite_lib(slug)
    key = f"invite:{client_ip(request)}"
    if await tries(key) >= CODE_TRIES:
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    inv = await db.invites.find_one({"code": invites.tidy(code), "library_id": lib["id"], "kind": "guest"}, {"_id": 0})
    st = invites.state(inv, lib) if inv else "expired"
    if st == "used":
        sub = await db.subscribers.find_one({"id": inv["used_by"]}, {"_id": 0})
        if sub and sub.get("password_hash"):
            raise HTTPException(status_code=409, detail="You already have a password. Sign in with your email.")
        res = await db.invites.update_one({"id": inv["id"], "revoked": {"$ne": True}, "devices": {"$lt": invites.GUEST_DEVICES}}, {"$inc": {"devices": 1}}) if sub else None
        if res and res.modified_count:  # their desk and comments stay with the device that opened it first
            return {"token": make_reader_token(sub["id"], lib["id"], own=False, via="invite"), "name": sub.get("name", "")}
        st = "expired"
    if st != "open":
        await failed_try(key)
        raise HTTPException(status_code=404, detail=await invite_text(lib))
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": inv["for_email"]}, {"_id": 0})
    if prev and prev.get("password_hash"):
        await claim_invite(inv, prev["id"])
        await db.subscribers.update_one({"id": prev["id"]}, {"$set": joined_by(inv)})
        raise HTTPException(status_code=409, detail="You already have a password. Sign in with your email.")
    sid = prev["id"] if prev else uuid.uuid4().hex[:12]
    await claim_invite(inv, sid)
    doc = {**joined_by(inv), **proven_now(), "reader": True, "updated_at": now_iso()}
    if not prev:
        doc["name"] = inv["for_name"]
    await db.subscribers.update_one({"library_id": lib["id"], "email": inv["for_email"]}, {"$set": doc, "$setOnInsert": {
        "id": sid, "owner_hash": lib["owner_hash"], "created_at": now_iso(), "source": "invite", "status": "added", "newsletter": False}}, upsert=True)
    own = not (prev and await has_private(lib["id"], sid))
    return {"token": make_reader_token(sid, lib["id"], own=own, via="invite"), "name": (prev or {}).get("name") or inv["for_name"]}


@api.post("/public/libraries/{slug}/invite/{code}/password")
async def invite_password(slug: str, code: str, body: PasswordIn, request: Request):
    """A leader's personal link: already registered by the owner, they only choose a password."""
    lib = await invite_lib(slug)
    key = f"invite:{client_ip(request)}"
    if await tries(key) >= CODE_TRIES:
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    inv = await db.invites.find_one({"code": invites.tidy(code), "library_id": lib["id"], "kind": "lead"}, {"_id": 0})
    st = invites.state(inv, lib) if inv else "expired"
    if st == "used":
        raise HTTPException(status_code=409, detail="You already have a password. Sign in with your email.")
    if st != "open":
        await failed_try(key)
        raise HTTPException(status_code=404, detail=await invite_text(lib))
    pw = (await asyncio.to_thread(bcrypt.hashpw, body.password.encode(), bcrypt.gensalt())).decode()
    prev = await db.subscribers.find_one({"library_id": lib["id"], "email": inv["for_email"]}, {"_id": 0})
    sid = prev["id"] if prev else uuid.uuid4().hex[:12]
    await claim_invite(inv, sid)
    doc = {**joined_by(inv), "name": inv["for_name"], "reader": True, **proven_now(), "password_hash": pw, "must_change": False, "updated_at": now_iso()}
    await db.subscribers.update_one({"library_id": lib["id"], "email": inv["for_email"]}, {"$set": doc, "$setOnInsert": {
        "id": sid, "owner_hash": lib["owner_hash"], "created_at": now_iso(), "reader_since": now_iso(), "source": "invite", "status": "added", "newsletter": False}}, upsert=True)
    await give_codes(lib, {**(prev or {}), **doc, "id": sid}, "leader")
    return {"token": make_reader_token(sid, lib["id"], own=True, via="invite"), "name": inv["for_name"]}


class CodeIn(BaseModel):
    code: str = Field(min_length=4, max_length=40)


@api.post("/public/libraries/{slug}/invite")
async def invite_redeem(slug: str, body: CodeIn, request: Request, x_reader: Optional[str] = Header(None)):
    """Someone with an account that isn't in yet, or no longer, enters a code."""
    lib = await invite_lib(slug)
    _, sub = await desk_owner(slug, x_reader)
    if invites.may_read(lib, sub):
        return {"ok": True}
    inv = await find_invite(lib, body.code, sub["email"], client_ip(request), sub)
    await claim_invite(inv, sub["id"])
    doc = joined_by(inv)
    await db.subscribers.update_one({"id": sub["id"]}, {"$set": doc})
    await give_codes(lib, {**sub, **doc}, "joiner")
    return {"ok": True}


class InviteAsk(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=5, max_length=200)
    organisation: str = Field("", max_length=160)
    knows: str = Field("", max_length=200)
    website: str = Field("", max_length=200)  # honeypot


@api.post("/public/libraries/{slug}/invite-request")
async def invite_ask(slug: str, body: InviteAsk, request: Request, background: BackgroundTasks):
    lib = await invite_lib(slug)
    if body.website:
        return {"ok": True}
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    if await over_limit(f"inviteask:{client_ip(request)}", 40, 3600):
        raise HTTPException(status_code=429, detail="Please wait a few minutes and try again.")
    doc = {k: " ".join(getattr(body, k).split()) for k in ("name", "organisation", "knows")}
    rid = uuid.uuid4().hex[:12]
    await db.invite_requests.update_one({"library_id": lib["id"], "email": email}, {"$set": {**doc, "at": now_iso(), "done": ""}, "$setOnInsert": {"id": rid}}, upsert=True)
    row = await db.invite_requests.find_one({"library_id": lib["id"], "email": email}, {"_id": 0, "id": 1})
    ws = lib["owner_hash"][3:]
    facts = " · ".join(x for x in (doc["organisation"], email, f"Knows {doc['knows']}" if doc["knows"] else "") if x)
    background.add_task(tell, ws, await owners_of(ws), "invite", row["id"], f"{doc['name']} asked to be invited", facts, f"/libraries/{lib['id']}?tab=invites", lib["id"])
    return {"ok": True}


async def names_of(sids: List[str]) -> Dict[str, dict]:
    return {x["id"]: x async for x in db.subscribers.find({"id": {"$in": sids}}, {"_id": 0, "id": 1, "name": 1, "email": 1})}


@api.get("/public/libraries/{slug}/invites")
async def my_invites(slug: str, x_reader: Optional[str] = Header(None)):
    """A colleague's own codes: which are still to give, and who joined with the others."""
    _, sub = await desk_owner(slug, x_reader)
    lib = await invite_lib(slug)
    if not lib.get("invite_only"):
        return {"codes": []}
    rows = await db.invites.find({"library_id": lib["id"], "by_sid": sub["id"], "revoked": {"$ne": True}}, {"_id": 0}).sort("created_at", 1).to_list(200)
    who = await names_of([r["used_by"] for r in rows if r.get("used_by")])
    out = []
    for r in rows:
        st, end = invites.state(r, lib), invites.expires(r, lib)
        if st == "expired":
            continue  # gone back to the owner
        out.append({"code": invites.pretty(r["code"]), "state": st, "until": end.isoformat() if end and st == "open" else "",
                    "who": who.get(r["used_by"], {}).get("name", "A colleague") if st == "used" else ""})
    return {"codes": out, "colleagues_only": invites.settings(lib)["colleagues_only"], "domain": TEAM_DOMAINS[0] if TEAM_DOMAINS else ""}


@api.get("/public/libraries/{slug}/shared/{code}")
async def shared_item(slug: str, code: str, request: Request):
    """The one card or video a shared link opens. For a whole issue, only its cover and headings."""
    lib = await invite_lib(slug)
    row = await db.shortlinks.find_one({"code": code[:20], "target.slug": slug}, {"_id": 0, "target": 1})
    t = (row or {}).get("target", {})
    if t.get("reel"):
        r = await db.reels.find_one({"id": t["reel"], "lid": lib["id"], "deleted": {"$ne": True}, "hidden": {"$ne": True}}, {"_id": 0})
        if r:
            return {"kind": "video", "video": {k: v for k, v in reel_view(r).items() if k in ("id", "video", "poster", "title", "caption", "duration", "width", "height")}}
    it = next((i for i in lib.get("items", []) if i["flipbook_id"] == t.get("issue")), None)
    fb = await db.flipbooks.find_one({"id": t["issue"], "is_deleted": False, "status": "ready"}, {"_id": 0, "toc": 1, "pages": {"$slice": 1}}) if it else None
    if not fb:
        raise HTTPException(status_code=404, detail="Not found")
    heads = flat_heads(fb.get("toc"))
    if 0 <= t.get("h", -1) < len(heads):
        h = heads[t["h"]]
        return {"kind": "card", "card": await share_text(lib, it["flipbook_id"], h["page"] or 0, h["title"], h["section"], client_ip(request))}
    return {"kind": "issue", "issue": {"label": issue_name(it), "cover": (fb.get("pages") or [""])[0], "sections": [x["section"] for x in fb.get("toc") or []][:6]}}


# ---- the dashboard: managers see who invited whom and invite clients; the switch, the numbers
# and the spare codes are the owner's
async def invite_admin(lid: str, authorization: Optional[str], owner: bool = False) -> tuple:
    claims, m = await member_of(authorization)
    if not sees_reader_data(m) or (owner and m.get("role") != "owner"):
        raise HTTPException(status_code=403, detail="Only the workspace owner can do this." if owner else "Only the workspace owner and managers can do this.")
    return await owned_library(lid, ws_owner(claims["ws"])), claims["uid"], m.get("role") == "owner"


def link_of(lib: dict, code: str, kind: str = "") -> str:
    # set=1: the page asks for a password even while the library is open to everyone
    return f"{FRONTEND_URL}/library/{lib['slug']}?invite={invites.pretty(code)}" + ("&set=1" if kind == "lead" else "")


@api.get("/libraries/{lid}/invites")
async def invites_board(lid: str, authorization: Optional[str] = Header(None)):
    lib, _, owner = await invite_admin(lid, authorization)
    cfg = invites.settings(lib)
    rows = await db.invites.find({"library_id": lid}, {"_id": 0}).sort("created_at", 1).to_list(5000)
    subs = await db.subscribers.find({"library_id": lid}, {"_id": 0, "id": 1, "name": 1, "email": 1, "created_at": 1, "invited_at": 1, "invited_by": 1, "round": 1, "guest": 1,
                                                          "access_off": 1, "invite_role": 1, "password_hash": 1}).to_list(5000)
    given: Dict[str, List[dict]] = {}
    for r in rows:
        if r.get("by_sid") and not r.get("revoked"):
            given.setdefault(r["by_sid"], []).append(r)
    badge = await reader_badges(lid, [x["id"] for x in subs])
    count = lambda sid, st: sum(1 for r in given.get(sid, []) if invites.state(r, lib) == st)
    people = [{"id": x["id"], "name": x.get("name", ""), "email": x.get("email", ""), "at": x.get("invited_at") or x.get("created_at", ""), "by": x.get("invited_by", "") if x.get("invited_at") else "",
               "colleague": is_ours(x.get("email", "")) and not x.get("guest"), "leader": x.get("invite_role") == "leader", "in": invites.may_read(lib, x),
               "joined": count(x["id"], "used"), "open": count(x["id"], "open"), "expired": count(x["id"], "expired"), "badges": badge.get(x["id"], [])}
              for x in subs]
    users = {u["id"]: u["name"] async for u in db.users.find({"id": {"$in": list({r["by_uid"] for r in rows if r.get("by_uid")})}}, {"_id": 0, "id": 1, "name": 1})}
    mine = []
    for r in reversed(rows):
        if r["kind"] == "member" or r.get("revoked"):
            continue
        end = invites.expires(r, lib)
        mine.append({"id": r["id"], "kind": r["kind"], "leader": bool(r.get("leader")), "code": invites.pretty(r["code"]), "link": link_of(lib, r["code"], r["kind"]), "state": invites.state(r, lib),
                     "name": r.get("for_name", ""), "email": r.get("for_email", ""), "note": r.get("note", ""), "used_by": r.get("used_by") or "", "by": users.get(r.get("by_uid", ""), ""),
                     "at": r["created_at"], "until": end.isoformat() if end else ""})
    asks = await db.invite_requests.find({"library_id": lid, "done": ""}, {"_id": 0, "library_id": 0}).sort("at", -1).to_list(200)
    return {"on": bool(lib.get("invite_only")), "since": lib.get("invite_since", ""), "settings": cfg, "owner": owner, "domain": TEAM_DOMAINS[0] if TEAM_DOMAINS else "",
            "spare": invites.spare_left(lib, rows), "people": people, "users": {f"u:{k}": v for k, v in users.items()}, "mine": mine, "requests": asks,
            "before": {"all": len(subs), "registered": sum(1 for x in subs if x.get("password_hash")), "colleagues": sum(1 for x in subs if is_ours(x.get("email", "")))}}


class InviteSettings(BaseModel):
    on: Optional[bool] = None
    leader: Optional[int] = Field(None, ge=0, le=20)
    joiner: Optional[int] = Field(None, ge=0, le=20)
    days: Optional[int] = Field(None, ge=1, le=90)
    spare: Optional[int] = Field(None, ge=0, le=500)
    colleagues_only: Optional[bool] = None
    keep: Optional[Literal["all", "registered"]] = None
    ask: Optional[int] = Field(None, ge=0, le=1000)
    ask_personal: Optional[int] = Field(None, ge=0, le=1000)


@api.put("/libraries/{lid}/invites")
async def invites_set(lid: str, body: InviteSettings, authorization: Optional[str] = Header(None)):
    lib, _, _ = await invite_admin(lid, authorization, owner=True)
    ch = body.model_dump(exclude_none=True)
    on = ch.pop("on", None)
    upd = {"invites": {**invites.settings(lib), **ch}}
    if on is not None and on != bool(lib.get("invite_only")):
        upd["invite_only"] = on
        if on:
            upd["invite_since"] = now_iso()  # everyone here before this moment is already in
    await db.libraries.update_one({"id": lid}, {"$set": upd})
    library_cache.clear()
    door_cache.clear()
    return await invites_board(lid, authorization)


class SpareIn(BaseModel):
    n: int = Field(1, ge=1, le=50)
    leader: bool = False
    note: str = Field("", max_length=80)


@api.post("/libraries/{lid}/invites/spare")
async def invites_spare(lid: str, body: SpareIn, authorization: Optional[str] = Header(None)):
    """Codes the owner hands out. One marked for a leader gives its reader a leader's share."""
    lib, uid, _ = await invite_admin(lid, authorization, owner=True)
    rows = await db.invites.find({"library_id": lid}, {"_id": 0}).to_list(5000)
    left = invites.spare_left(lib, rows)["left"]
    if body.n > left:
        raise HTTPException(status_code=400, detail=f"You have {left} spare code{'' if left == 1 else 's'} left. Raise the number of spare codes in the settings above to make more.")
    made = await mint(lib, body.n, "spare", by_uid=uid, leader=body.leader, note=" ".join(body.note.split()), round=1)
    return {"codes": [{"code": invites.pretty(r["code"]), "link": link_of(lib, r["code"])} for r in made]}


class LeadersIn(BaseModel):
    people: str = Field(min_length=3, max_length=8000)


@api.post("/libraries/{lid}/invites/leaders")
async def invites_leaders(lid: str, body: LeadersIn, authorization: Optional[str] = Header(None)):
    """The leadership group, from a pasted list of names and emails. Someone who already has a
    password joins the group at once; everyone else gets a personal link to choose one."""
    lib, uid, _ = await invite_admin(lid, authorization, owner=True)
    people, skipped = invites.read_people(body.people)
    links = ready = 0
    for name, email in people[:100]:
        if not is_ours(email):
            skipped.append(email)
            continue
        sub = await db.subscribers.find_one({"library_id": lid, "email": email}, {"_id": 0})
        if sub and sub.get("password_hash"):
            doc = {"invite_role": "leader", "guest": False, "access_off": False}
            if not invites.may_read(lib, {**sub, **doc}):
                doc.update({"invited_at": now_iso(), "invited_by": f"u:{uid}"})
            await db.subscribers.update_one({"id": sub["id"]}, {"$set": doc})
            await give_codes(lib, {**sub, **doc}, "leader")
            ready += 1
            continue
        links += 1
        if await lead_waiting(lib, email):  # the link they were sent goes on working
            await db.invites.update_many({"library_id": lid, "kind": "lead", "for_email": email, "used_by": None}, {"$set": {"for_name": name}})
            continue
        await mint(lib, 1, "lead", by_uid=uid, for_name=name, for_email=email, leader=True, round=1)
    return {"links": links, "ready": ready, "skipped": skipped}


class GuestIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=5, max_length=200)


@api.post("/libraries/{lid}/invites/guest")
async def invites_guest(lid: str, body: GuestIn, authorization: Optional[str] = Header(None)):
    """A personal invitation for a client: a link that opens for them, with nothing to type."""
    lib, uid, _ = await invite_admin(lid, authorization)
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    await db.invites.update_many({"library_id": lid, "kind": "guest", "for_email": email, "used_by": None}, {"$set": {"revoked": True}})  # the newest link is the one that works
    r = (await mint(lib, 1, "guest", by_uid=uid, for_name=" ".join(body.name.split()), for_email=email, round=1))[0]
    await db.invite_requests.update_many({"library_id": lid, "email": email}, {"$set": {"done": "invited"}})
    return {"code": invites.pretty(r["code"]), "link": link_of(lib, r["code"]), "name": r["for_name"], "email": email}


@api.delete("/libraries/{lid}/invites/{iid}")
async def invites_withdraw(lid: str, iid: str, authorization: Optional[str] = Header(None)):
    await invite_admin(lid, authorization, owner=True)
    res = await db.invites.update_one({"library_id": lid, "id": iid, "used_by": None}, {"$set": {"revoked": True}})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="That code has already been used.")
    return {"ok": True}


class PersonIn(BaseModel):
    leader: Optional[bool] = None
    access: Optional[bool] = None


@api.put("/libraries/{lid}/invites/people/{sid}")
async def invites_person(lid: str, sid: str, body: PersonIn, authorization: Optional[str] = Header(None)):
    """Put a colleague in the leadership group (and top up their codes), or stop and restore someone's access."""
    lib, uid, _ = await invite_admin(lid, authorization, owner=True)
    sub = await db.subscribers.find_one({"library_id": lid, "id": sid}, {"_id": 0})
    if not sub:
        raise HTTPException(status_code=404, detail="Reader not found")
    doc = {}
    if body.leader is not None:
        if body.leader and (sub.get("guest") or not is_ours(sub.get("email", ""))):
            raise HTTPException(status_code=400, detail="Only colleagues can be in the leadership group.")
        doc["invite_role"] = "leader" if body.leader else ""
    if body.access is not None:
        doc["access_off"] = not body.access
        if body.access and not invites.may_read(lib, {**sub, "access_off": False}):
            doc.update({"invited_at": now_iso(), "invited_by": f"u:{uid}"})
    if doc:
        await db.subscribers.update_one({"id": sid}, {"$set": doc})
    if body.leader:
        await give_codes(lib, {**sub, **doc}, "leader")
    if body.access is False:
        await db.invites.update_many({"library_id": lid, "by_sid": sid, "used_by": None}, {"$set": {"revoked": True}})
    return {"ok": True}


@api.delete("/libraries/{lid}/invites/requests/{rid}")
async def invites_request_done(lid: str, rid: str, authorization: Optional[str] = Header(None)):
    await invite_admin(lid, authorization)
    await db.invite_requests.update_one({"library_id": lid, "id": rid}, {"$set": {"done": "dismissed"}})
    return {"ok": True}


# ---------------------------------------------------------------- short share links
# /s/Ab3xK9 (and /s/Ab3xK9/w for the channel it went out on) instead of a long /api/share/... link.
# The code is stored with what it opens, not with a host name, so the same codes keep working
# when the site moves to the firm's own address. SHORT_BASE is the address links are written with:
# unset, they are <this API>/s/<code>; set to a links-only site (e.g. https://sdu-spots.onrender.com,
# which rewrites /* to <this API>/s/*), they are <that site>/<code>.
SHORT_BASE = os.environ.get("SHORT_BASE", "").rstrip("/")
SHORT_VIA = {"w": "whatsapp", "l": "linkedin", "e": "email", "c": "copy", "s": "share"}
SHORT_ABC = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O, 1/l/I


class ShortIn(BaseModel):
    issue: str = Field("", max_length=80)
    h: int = Field(-1, ge=-1, le=500)
    page: int = Field(0, ge=0, le=2000)
    reel: str = Field("", max_length=80)


async def short_code(target: dict, key: str, limit: int, window_s: int) -> Optional[str]:
    """The code for what a link opens, made the first time it is asked for."""
    hit = await db.shortlinks.find_one({"target": target}, {"_id": 0, "code": 1})
    if hit:
        return hit["code"]
    if await over_limit(key, limit, window_s):
        return None
    for _ in range(8):
        code = "".join(secrets.choice(SHORT_ABC) for _ in range(6))
        if not await db.shortlinks.find_one({"code": code}, {"_id": 1}):
            break
    await db.shortlinks.insert_one({"code": code, "target": target, "created_at": now_iso()})
    return code


@api.post("/public/libraries/{slug}/short")
async def make_short(slug: str, body: ShortIn, request: Request):
    lib = await db.libraries.find_one({"slug": slug, "is_deleted": False}, {"_id": 0, "items": 1})
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")
    if body.issue and body.issue not in {i["flipbook_id"] for i in lib.get("items", [])}:
        raise HTTPException(status_code=404, detail="Not found")
    if body.reel and not await db.reels.find_one({"id": body.reel, "slug": slug, "deleted": {"$ne": True}}, {"_id": 1}):
        raise HTTPException(status_code=404, detail="Not found")
    target = {"slug": slug, "issue": body.issue, "h": body.h if body.issue else -1, "page": body.page if body.issue else 0, "reel": body.reel}
    code = await short_code(target, f"short:{client_ip(request)}", 60, 3600)
    if not code:
        raise HTTPException(status_code=429, detail="Too many links just now")
    return {"code": code, "url": f"{SHORT_BASE}/{code}" if SHORT_BASE else f"{public_base(request)}/s/{code}"}


@app.get("/s/{code}")
@app.get("/s/{code}/{v}")
async def open_short(code: str, request: Request, v: str = ""):
    row = await db.shortlinks.find_one({"code": code}, {"_id": 0})
    if not row:
        return RedirectResponse(FRONTEND_URL, status_code=302)
    t = row["target"]
    here = f"{public_base(request)}/s/{code}" + (f"/{v}" if v else "")
    return await share_html(t["slug"], request, t.get("issue", ""), t.get("page", 0), t.get("h", -1), SHORT_VIA.get(v, ""), t.get("reel", ""), here=here, code=code)


app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)


async def keep_awake() -> None:
    """Render's free plan puts the API to sleep after 15 minutes without outside requests.
    The server visits its own public address every 10 minutes, which counts as a visit,
    so it stays awake without any outside service. One always-on free service fits in
    Render's 750 free hours a month. Set KEEP_AWAKE=0 to turn it off."""
    base = os.environ.get("RENDER_EXTERNAL_URL", "").rstrip("/")  # set by Render itself
    if not base or os.environ.get("KEEP_AWAKE", "1") == "0":
        return
    import httpx
    await asyncio.sleep(60)
    async with httpx.AsyncClient(timeout=30) as client:
        while True:
            try:
                await client.get(f"{base}/api/health")
            except Exception as e:
                logger.info("Keep-awake ping failed: %s", e)
            await asyncio.sleep(600)


@app.on_event("startup")
async def startup():
    global JWT_SECRET
    asyncio.create_task(keep_awake())
    if not JWT_SECRET:
        # one stable signing secret per deployment, kept in the database
        doc = await db.settings.find_one({"_id": "jwt_secret"})
        if not doc:
            try:
                await db.settings.insert_one({"_id": "jwt_secret", "value": secrets.token_urlsafe(48)})
            except DuplicateKeyError:
                pass
            doc = await db.settings.find_one({"_id": "jwt_secret"})
        JWT_SECRET = doc["value"]
    await db.users.create_index("email", unique=True)
    await db.users.create_index("id", unique=True)
    await db.workspaces.create_index("id", unique=True)
    await db.workspaces.create_index("slug", unique=True)
    await db.members.create_index([("workspace_id", 1), ("user_id", 1)], unique=True)
    await db.libraries.create_index("slug", unique=True)
    await db.libraries.create_index("owner_hash")
    await db.subscribers.create_index([("library_id", 1), ("email", 1)], unique=True)
    await db.reactions.create_index([("flipbook_id", 1), ("visitor", 1)], unique=True)
    await db.pulse.create_index([("library_id", 1), ("key", 1), ("visitor", 1)], unique=True)
    await db.pulse.create_index([("library_id", 1), ("last", 1)])
    await db.team_devices.create_index([("owner_hash", 1), ("visitor", 1)], unique=True)
    await db.pagetext.create_index([("flipbook_id", 1), ("page", 1)], unique=True)
    await db.asks.create_index([("library_id", 1), ("created_at", -1)])
    await db.asks.create_index("sid", sparse=True)
    await db.hits.create_index([("k", 1), ("at", 1)])
    await db.audio.create_index([("library_id", 1), ("flipbook_id", 1)], unique=True)
    # audio cut short by a restart carries on from its last finished part
    await db.audio.update_many({"status": "generating"}, {"$set": {"status": "waiting", "resume_at": now_iso()}})
    await db.audio_parts.create_index([("flipbook_id", 1), ("i", 1)], unique=True)
    asyncio.create_task(finish_removals())
    asyncio.create_task(audio_queue_loop())
    asyncio.create_task(milestone_loop())
    await db.milestones.create_index([("library_id", 1), ("key", 1)], unique=True)
    await db.notices.create_index([("ws", 1), ("at", -1)])
    await db.resets.create_index("exp", expireAfterSeconds=86400)
    await db.readlog.create_index([("sid", 1), ("flipbook_id", 1)], unique=True)
    await db.readlog.create_index("library_id")
    await db.desk.create_index([("sid", 1), ("library_id", 1), ("updated_at", -1)])
    await db.desk.create_index("id", unique=True)
    await db.comments.create_index([("library_id", 1), ("flipbook_id", 1), ("created_at", 1)])
    await db.comments.create_index("id", unique=True)
    await db.push_subs.create_index([("kind", 1), ("uid", 1)])
    await db.push_subs.create_index([("kind", 1), ("sid", 1)])
    await db.handoffs.create_index("jti", unique=True)
    await db.invites.create_index("code", unique=True)
    await db.invites.create_index([("library_id", 1), ("by_sid", 1)])
    await db.handoffs.create_index("at", expireAfterSeconds=7200)
    await db.hits.create_index("at", expireAfterSeconds=90000)
    await db.pagewords.create_index([("flipbook_id", 1), ("page", 1)], unique=True)
    try:
        await asyncio.to_thread(store.head_bucket, Bucket=S3_BUCKET)
        logger.info(f"Storage ready (bucket: {S3_BUCKET})")
    except Exception as e:
        logger.error(f"Storage check failed: {e}")
    await db.flipbooks.create_index("id", unique=True)
    await db.flipbooks.create_index("owner_hash")
    await db.files.create_index("storage_path")
    await db.brands.create_index("owner_hash", unique=True)
    await db.stats.create_index("flipbook_id", unique=True)
    await db.visitors.create_index([("flipbook_id", 1), ("visitor", 1)], unique=True)
    await db.lens.create_index([("library_id", 1), ("flipbook_id", 1), ("industry", 1)], unique=True)
    # finish conversions a restart cut short; older uploads without a saved PDF can't be resumed
    async for fb in db.flipbooks.find({"status": "processing", "is_deleted": False}, {"_id": 0, "id": 1, "owner_hash": 1, "pdf_src": 1}):
        if fb.get("pdf_src"):
            await db.flipbooks.update_one({"id": fb["id"]}, {"$set": {"pages_done": 0}})
            asyncio.create_task(convert_job(fb["id"], fb["owner_hash"]))
        else:
            await db.flipbooks.update_one({"id": fb["id"]}, {"$set": {"status": "failed", "error": INTERRUPTED}})
    asyncio.create_task(backfill_cover_masks())


async def backfill_cover_masks():
    """Issues converted before cover masks existed: read just the cover of each saved PDF."""
    await asyncio.sleep(20)
    async for fb in db.flipbooks.find({"status": "ready", "is_deleted": False, "cover_mask": {"$exists": False}}, {"_id": 0, "id": 1, "pdf_path": 1}):
        if not fb.get("pdf_path"):
            continue
        local = CACHE_DIR / f"cover-{fb['id']}.pdf"
        async with convert_lock:
            try:
                await asyncio.to_thread(download_to, fb["pdf_path"], local)
                def one():
                    with fitz.open(str(local)) as d:
                        return cover_mask(d[0])
                mask = await asyncio.to_thread(one)
                await db.flipbooks.update_one({"id": fb["id"]}, {"$set": {"cover_mask": mask}})
            except Exception as e:
                logger.warning("Cover mask for %s failed: %s", fb["id"], e)
                # don't retry on every restart; each retry re-downloads the PDF
                await db.flipbooks.update_one({"id": fb["id"]}, {"$set": {"cover_mask": None}})
            finally:
                local.unlink(missing_ok=True)
                fitz.TOOLS.store_shrink(100)
                gc.collect()
        await asyncio.sleep(0.5)


@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()
