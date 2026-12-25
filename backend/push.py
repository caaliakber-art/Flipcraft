"""Phone and computer notifications (Web Push).

A person switches them on for one browser; the browser hands over an address at its own
maker's push service (Google, Apple, Mozilla or Microsoft) and a key, so the text is
encrypted end to end. The signing key pair is made once and kept in the database, so there
is nothing to configure on the server."""
import asyncio
import base64
import json
import logging
from typing import List, Optional
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pymongo.errors import DuplicateKeyError
from pywebpush import WebPushException, webpush

logger = logging.getLogger(__name__)

# The server posts to the address a browser gives it, so only real push services are accepted.
HOSTS = ("push.apple.com", "googleapis.com", "push.services.mozilla.com", "notify.windows.com")
PER_PERSON = 10  # devices


def allowed(endpoint: str) -> bool:
    try:
        u = urlsplit(endpoint)
        port = u.port
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and port in (None, 443) and not u.username and any(host == h or host.endswith("." + h) for h in HOSTS)


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _new_keys() -> dict:
    k = ec.generate_private_key(ec.SECP256R1())
    return {"private": _b64(k.private_numbers().private_value.to_bytes(32, "big")),
            "public": _b64(k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))}


async def keys(db) -> dict:
    doc = await db.settings.find_one({"_id": "push_keys"})
    if not doc:
        try:
            await db.settings.insert_one({"_id": "push_keys", **_new_keys()})
        except DuplicateKeyError:
            pass
        doc = await db.settings.find_one({"_id": "push_keys"})
    return doc


def _send_one(sub: dict, data: str, private: str, contact: str) -> Optional[int]:
    """The push service's refusal code, or None when it accepted the message."""
    try:
        webpush({"endpoint": sub["endpoint"], "keys": sub["keys"]}, data=data, vapid_private_key=private,
                vapid_claims={"sub": contact}, ttl=3 * 86400, timeout=10)
        return None
    except WebPushException as e:
        code = e.response.status_code if e.response is not None else 0
        logger.warning("Notification refused (%s) by %s", code, urlsplit(sub["endpoint"]).hostname)
        return code
    except Exception as e:  # one unreachable device must not stop the others
        logger.warning("Notification failed: %s", type(e).__name__)
        return 0


async def send(db, subs: List[dict], message: dict, contact: str) -> int:
    """Sends one message to each device; forgets devices whose browser has withdrawn."""
    if not subs:
        return 0
    k = await keys(db)
    data = json.dumps(message, ensure_ascii=False)
    codes = await asyncio.gather(*(asyncio.to_thread(_send_one, s, data, k["private"], contact) for s in subs))
    gone = [s["endpoint"] for s, c in zip(subs, codes) if c in (404, 410)]
    if gone:
        await db.push_subs.delete_many({"endpoint": {"$in": gone}})
    return sum(1 for c in codes if c is None)
