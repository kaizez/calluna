#!/usr/bin/env python3
import asyncio
import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
import uvicorn

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import context_store
PWA_ROOT = ROOT / "pwa"
PWA_ICON_FILES = {
    "icon-192-v7.png", "icon-512-v7.png", "icon-512-maskable-v7.png", "apple-touch-icon-v7.png",
}
VOICE_PROFILE = os.environ.get("VOICE_PROFILE", "").strip() or None
LIVE_PAGE_ORIGINS = {
    origin.strip().rstrip("/") for origin in os.environ.get(
        "VOICE_LIVE_PAGE_ORIGINS", "",
    ).split(",") if origin.strip()
}
PLUGIN_API = ROOT / "plugins" / "talk-desktop" / "dashboard" / "plugin_api.py"
API_BASE = os.environ.get("VOICE_API_BASE_URL", "http://127.0.0.1:8642").rstrip("/")
BG_SESSION_ID = os.environ.get("VOICE_BACKGROUND_SESSION_ID", "calluna_background")
BG_MODEL = os.environ.get("VOICE_BACKGROUND_MODEL", "").strip()
BG_PROVIDER = os.environ.get("VOICE_BACKGROUND_PROVIDER", "").strip()
BG_SYSTEM_PROMPT = (
    "You are the persistent Hermes background worker for a live voice session. "
    "Use the configured Hermes profile's memory, tools, and skills. Do not claim success unless "
    "you executed the action and verified it. Keep replies concise and suitable to read aloud."
)
_DELEGATE_LOCK = asyncio.Lock()
_BG_SESSION_READY = False



def _api_request(path: str, payload: dict | None = None, method: str | None = None):
    key = os.environ.get("API_SERVER_KEY", "")
    if not key:
        raise RuntimeError("Hermes API server key is not configured for the live bridge")
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API_BASE + path, data=data,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method=method or ("POST" if payload is not None else "GET"),
    )
    try:
        with urllib.request.urlopen(req, timeout=240) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:2000]
        raise RuntimeError(f"Hermes API returned HTTP {exc.code}: {detail}") from None
    return json.loads(raw) if raw else {}


def _ensure_background_session():
    global _BG_SESSION_READY
    if _BG_SESSION_READY:
        return
    if not BG_MODEL or not BG_PROVIDER:
        raise RuntimeError("Set VOICE_BACKGROUND_MODEL and VOICE_BACKGROUND_PROVIDER to enable task delegation")
    create_payload = {
        "id": BG_SESSION_ID,
        "title": "Calluna Background Context",
        "source": "calluna",
        "system_prompt": BG_SYSTEM_PROMPT,
        "model": BG_MODEL,
        "provider": BG_PROVIDER,
        "require_model_lock": True,
    }
    try:
        _api_request("/api/sessions", create_payload)
    except RuntimeError as exc:
        if "HTTP 409" not in str(exc):
            raise
        _api_request(f"/api/sessions/{BG_SESSION_ID}")
    _api_request(f"/api/sessions/{BG_SESSION_ID}/model", {
        "model": BG_MODEL,
        "provider": BG_PROVIDER,
    })
    _BG_SESSION_READY = True

spec = importlib.util.spec_from_file_location("talk_desktop_plugin_api", PLUGIN_API)
plugin_api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin_api)

app = FastAPI(title="Calluna - Hermes live voice continuity")
app.include_router(plugin_api.router, prefix="/api/plugins/talk-desktop")

class Delegation(BaseModel):
    request: str


class ContextStart(BaseModel):
    call_id: str


class ContextTurn(BaseModel):
    call_id: str
    turn_id: str
    sequence: int
    role: str
    text: str


class ContextFinish(BaseModel):
    call_id: str


class ContextSnapshotTurn(BaseModel):
    sequence: int
    role: str
    text: str


class ContextSnapshot(BaseModel):
    call_id: str
    turns: list[ContextSnapshotTurn]


class ContextImport(BaseModel):
    transcript: str


_CONTEXT_ID = re.compile(r"^[A-Za-z0-9:_-]{8,120}$")


def _authorize_context_request(request: Request) -> None:
    origin = (request.headers.get("origin") or "").rstrip("/")
    referer = request.headers.get("referer") or ""
    if origin in LIVE_PAGE_ORIGINS:
        return
    if any(referer == allowed or referer.startswith(allowed + "/") for allowed in LIVE_PAGE_ORIGINS):
        return
    raise HTTPException(403, "Context access is limited to the live voice app")


def _validate_context_id(value: str) -> str:
    value = str(value or "")
    if not _CONTEXT_ID.fullmatch(value):
        raise HTTPException(400, "invalid context id")
    return value


def _context_payload(result: dict):
    return {"ok": True, "storage": "server", **result}


def _is_hindsight_recall_request(text: str) -> bool:
    s = re.sub(r"\s+", " ", text.lower().replace("’", "'")).strip()
    if re.search(r"\bremember\s+to\b", s):
        return False
    if re.search(r"\bhindsight\b", s) and re.search(r"\b(search|look|lookup|find|recall|retrieve|remember|memory|memories)\b", s):
        return True
    return bool(re.search(
        r"\b(?:do you remember|what do you remember|what did i (?:say|tell you|ask)|"
        r"what have i told you|what did we (?:discuss|decide|talk about|go over)|recall what|"
        r"look up my (?:saved )?memory|search (?:hindsight|my memories)|from hindsight|stored memory|"
        r"what (?:is|are|was|were) my (?:saved|usual|preferred|remembered)\b|what do i (?:prefer|like|want))\b",
        s,
    ))


@app.get("/config")
def app_config():
    return {
        "name": "Calluna",
        "assistantName": os.environ.get("VOICE_ASSISTANT_NAME", "Assistant"),
        "profile": VOICE_PROFILE,
    }

@app.get("/manifest.webmanifest", include_in_schema=False)
def pwa_manifest():
    return FileResponse(
        PWA_ROOT / "manifest.webmanifest",
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )

@app.get("/service-worker.js", include_in_schema=False)
def pwa_service_worker():
    return FileResponse(
        PWA_ROOT / "service-worker.js",
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache"},
    )

@app.get("/icons/{filename}", include_in_schema=False)
def pwa_icon(filename: str):
    if filename not in PWA_ICON_FILES:
        raise HTTPException(404, "icon not found")
    return FileResponse(
        PWA_ROOT / "icons" / filename,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=604800"},
    )

@app.get("/")
def index():
    return FileResponse(ROOT / "live.html")

@app.get("/health")
def health():
    return {"ok": True, "service": "calluna"}


@app.get("/context")
def get_voice_context(request: Request, exclude_call_id: str | None = None):
    _authorize_context_request(request)
    if exclude_call_id:
        exclude_call_id = _validate_context_id(exclude_call_id)
    return _context_payload(context_store.get_context(exclude_call_id))


@app.post("/context/start")
def start_voice_context(body: ContextStart, request: Request):
    _authorize_context_request(request)
    call_id = _validate_context_id(body.call_id)
    return _context_payload(context_store.start_call(call_id))


@app.post("/context/turn")
def save_voice_context_turn(body: ContextTurn, request: Request):
    _authorize_context_request(request)
    call_id = _validate_context_id(body.call_id)
    turn_id = _validate_context_id(body.turn_id)
    try:
        result = context_store.append_turn(call_id, turn_id, body.sequence, body.role, body.text)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _context_payload(result)


@app.post("/context/finish")
def finish_voice_context(body: ContextFinish, request: Request):
    _authorize_context_request(request)
    return _context_payload(context_store.finish_call(_validate_context_id(body.call_id)))


@app.post("/context/snapshot")
def snapshot_voice_context(body: ContextSnapshot, request: Request):
    _authorize_context_request(request)
    call_id = _validate_context_id(body.call_id)
    return _context_payload(context_store.save_snapshot(call_id, [turn.model_dump() if hasattr(turn, "model_dump") else turn.dict() for turn in body.turns]))


@app.post("/context/import")
def import_voice_context(body: ContextImport, request: Request):
    _authorize_context_request(request)
    try:
        result = context_store.import_legacy(body.transcript)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _context_payload({"previous": result})


@app.delete("/context")
def clear_voice_context(request: Request):
    _authorize_context_request(request)
    context_store.clear_context()
    return {"ok": True, "storage": "server", "cleared": True}


@app.post("/delegate")
async def delegate(body: Delegation, http_request: Request):
    request = body.request.strip()
    if not request:
        raise HTTPException(400, "request is required")
    if len(request) > 4000:
        raise HTTPException(413, "request too long")

    if _is_hindsight_recall_request(request) and VOICE_PROFILE:
        if http_request.headers.get("origin") not in LIVE_PAGE_ORIGINS:
            raise HTTPException(403, "Hindsight recall requires the live page origin")
        try:
            memory = await asyncio.to_thread(plugin_api.hindsight_fast_recall, VOICE_PROFILE, request)
            if memory.get("status") != "unavailable":
                return {
                    "ok": True,
                    "result": memory.get("text") or "No matching stored Hindsight memory found.",
                    "fast_path": True,
                    "memory_recall": True,
                    "memory_status": memory.get("status"),
                }
        except Exception:  # noqa: BLE001
            pass  # fall back to the persistent Hermes worker if the local lookup is down

    def run_background_task():
        _ensure_background_session()
        response = _api_request(f"/api/sessions/{BG_SESSION_ID}/chat", {
            "message": request,
            "model": BG_MODEL,
            "provider": BG_PROVIDER,
            "model_options": _FAST_MODEL_OPTIONS,
            "require_model_lock": True,
        })
        result = ((response.get("message") or {}).get("content") or "").strip()
        if response.get("status") != "completed" or not result:
            raise RuntimeError(result or f"Hermes session ended with status {response.get('status', 'unknown')}")
        return result

    try:
        async with _DELEGATE_LOCK:
            result = await asyncio.wait_for(asyncio.to_thread(run_background_task), timeout=240)
    except asyncio.TimeoutError:
        raise HTTPException(504, "Hermes background task timed out")
    except Exception as exc:
        raise HTTPException(502, str(exc)[:3000]) from None
    return {"ok": True, "result": result[-4000:]}

if __name__ == "__main__":
    cert = os.environ.get("VOICE_TLS_CERT")
    key = os.environ.get("VOICE_TLS_KEY")
    if bool(cert) != bool(key):
        raise SystemExit("Set both VOICE_TLS_CERT and VOICE_TLS_KEY, or neither.")
    uvicorn.run(
        app,
        host=os.environ.get("VOICE_HOST", "127.0.0.1"),
        port=int(os.environ.get("VOICE_PORT", "8766")),
        ssl_certfile=cert,
        ssl_keyfile=key,
    )
