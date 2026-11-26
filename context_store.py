"""Bounded server-side persistence for cross-call voice recaps."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any

_DEFAULT_DB = Path.home() / ".calluna" / "voice-context.sqlite3"
DB_PATH = Path(os.environ.get("VOICE_CONTEXT_DB", str(_DEFAULT_DB))).expanduser()
_MAX_TURNS_PER_CALL = 120
_MAX_TEXT_CHARS = 6000
_MAX_CALLS = 8


def _secure(path: Path) -> None:
    try:
        path.chmod(0o600)
    except OSError:
        pass


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        DB_PATH.parent.chmod(0o700)
    except OSError:
        pass
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS calls (
            call_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            started_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            ended_at REAL,
            summary TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS turns (
            turn_id TEXT PRIMARY KEY,
            call_id TEXT NOT NULL REFERENCES calls(call_id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user','assistant')),
            text TEXT NOT NULL,
            created_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS turns_call_sequence ON turns(call_id, sequence);
        """
    )
    _secure(DB_PATH)
    _secure(Path(str(DB_PATH) + "-wal"))
    _secure(Path(str(DB_PATH) + "-shm"))
    return conn


@contextmanager
def _db():
    conn = _connect()
    try:
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()
        _secure(Path(str(DB_PATH) + "-wal"))
        _secure(Path(str(DB_PATH) + "-shm"))


def _clip(value: str, limit: int) -> str:
    value = re.sub(r"\s+", " ", str(value or "")).strip()
    if len(value) <= limit:
        return value
    return value[: limit - 1].rsplit(" ", 1)[0] + "…"


def _turns(conn: sqlite3.Connection, call_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT turn_id, sequence, role, text, created_at FROM turns WHERE call_id=? ORDER BY sequence",
        (call_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def _summary(turns: list[dict[str, Any]]) -> str:
    users = [str(t["text"]).strip() for t in turns if t["role"] == "user" and str(t["text"]).strip()]
    assistants = [str(t["text"]).strip() for t in turns if t["role"] == "assistant" and str(t["text"]).strip()]
    lines: list[str] = []
    if users:
        lines.append("User asked: " + _clip(users[0], 220))
        if len(users) > 1 and users[-1].strip() != users[0].strip():
            lines.append("Follow-up: " + _clip(users[-1], 220))
    if assistants:
        lines.append("Assistant replied: " + _clip(assistants[-1], 320))
    return "\n".join(lines) if lines else "No transcript was captured for this call."


def _payload(conn: sqlite3.Connection, row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    turns = _turns(conn, row["call_id"])
    summary = row["summary"] or _summary(turns)
    if summary != row["summary"]:
        conn.execute("UPDATE calls SET summary=? WHERE call_id=?", (summary, row["call_id"]))
    return {
        "call_id": row["call_id"],
        "status": row["status"],
        "summary": summary,
        "turn_count": len(turns),
        "updated_at": row["updated_at"],
        "transcript": [{"role": t["role"], "text": t["text"]} for t in turns],
    }


def _latest(conn: sqlite3.Connection, exclude_call_id: str | None = None) -> sqlite3.Row | None:
    if exclude_call_id:
        return conn.execute(
            "SELECT calls.* FROM calls WHERE calls.call_id<>? AND EXISTS "
            "(SELECT 1 FROM turns WHERE turns.call_id=calls.call_id) ORDER BY calls.started_at DESC LIMIT 1",
            (exclude_call_id,),
        ).fetchone()
    return conn.execute(
        "SELECT calls.* FROM calls WHERE EXISTS "
        "(SELECT 1 FROM turns WHERE turns.call_id=calls.call_id) ORDER BY calls.started_at DESC LIMIT 1"
    ).fetchone()


def get_context(exclude_call_id: str | None = None) -> dict[str, Any]:
    with _db() as conn:
        row = _latest(conn, exclude_call_id)
        if row is not None and row["status"] == "active" and not exclude_call_id:
            now = time.time()
            conn.execute(
                "UPDATE calls SET status='interrupted', ended_at=COALESCE(ended_at,?), updated_at=? WHERE call_id=?",
                (now, now, row["call_id"]),
            )
            row = _latest(conn, exclude_call_id)
        return {"previous": _payload(conn, row)}


def start_call(call_id: str) -> dict[str, Any]:
    now = time.time()
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE calls SET status='interrupted', ended_at=COALESCE(ended_at,?), updated_at=? WHERE status='active'",
            (now, now),
        )
        previous = _payload(conn, _latest(conn))
        conn.execute(
            "INSERT OR IGNORE INTO calls(call_id,status,started_at,updated_at) VALUES(?,?,?,?)",
            (call_id, "active", now, now),
        )
        conn.execute(
            "DELETE FROM calls WHERE call_id IN (SELECT call_id FROM calls ORDER BY started_at DESC LIMIT -1 OFFSET ?)",
            (_MAX_CALLS,),
        )
        return {"previous": previous, "current_call_id": call_id}


def append_turn(call_id: str, turn_id: str, sequence: int, role: str, text: str) -> dict[str, Any]:
    now = time.time()
    text = str(text).strip()
    if role not in {"user", "assistant"}:
        raise ValueError("role must be user or assistant")
    if not text or len(text) > _MAX_TEXT_CHARS:
        raise ValueError("turn text is empty or too long")
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT OR IGNORE INTO calls(call_id,status,started_at,updated_at) VALUES(?,?,?,?)",
            (call_id, "active", now, now),
        )
        conn.execute(
            "INSERT OR IGNORE INTO turns(turn_id,call_id,sequence,role,text,created_at) VALUES(?,?,?,?,?,?)",
            (turn_id, call_id, max(0, min(int(sequence), _MAX_TURNS_PER_CALL - 1)), role, text, now),
        )
        conn.execute("UPDATE calls SET status='active',ended_at=NULL,updated_at=? WHERE call_id=?", (now, call_id))
        conn.execute(
            "DELETE FROM turns WHERE call_id=? AND turn_id NOT IN "
            "(SELECT turn_id FROM turns WHERE call_id=? ORDER BY sequence DESC LIMIT ?)",
            (call_id, call_id, _MAX_TURNS_PER_CALL),
        )
        turns = _turns(conn, call_id)
        summary = _summary(turns)
        conn.execute("UPDATE calls SET summary=? WHERE call_id=?", (summary, call_id))
        return {"summary": summary, "turn_count": len(turns)}


def finish_call(call_id: str) -> dict[str, Any]:
    now = time.time()
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE calls SET status='completed', ended_at=?, updated_at=? WHERE call_id=?",
            (now, now, call_id),
        )
        turns = _turns(conn, call_id)
        summary = _summary(turns)
        conn.execute("UPDATE calls SET summary=? WHERE call_id=?", (summary, call_id))
        return {"call_id": call_id, "status": "completed", "summary": summary, "turn_count": len(turns)}


def save_snapshot(call_id: str, turns: list[dict[str, Any]]) -> dict[str, Any]:
    now = time.time()
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT OR IGNORE INTO calls(call_id,status,started_at,updated_at) VALUES(?,?,?,?)",
            (call_id, "interrupted", now, now),
        )
        for item in turns[-4:]:
            role = str(item.get("role") or "")
            text = str(item.get("text") or "").strip()
            sequence = max(0, min(int(item.get("sequence", 0)), _MAX_TURNS_PER_CALL - 1))
            if role not in {"user", "assistant"} or not text:
                continue
            text = text[:_MAX_TEXT_CHARS]
            conn.execute(
                "INSERT OR IGNORE INTO turns(turn_id,call_id,sequence,role,text,created_at) VALUES(?,?,?,?,?,?)",
                (f"{call_id}:{sequence}", call_id, sequence, role, text, now),
            )
        turns_saved = _turns(conn, call_id)
        summary = _summary(turns_saved)
        conn.execute(
            "UPDATE calls SET status='interrupted',ended_at=?,updated_at=?,summary=? WHERE call_id=?",
            (now, now, summary, call_id),
        )
        return {"call_id": call_id, "status": "interrupted", "summary": summary, "turn_count": len(turns_saved)}


def import_legacy(transcript: str) -> dict[str, Any]:
    transcript = str(transcript or "").strip()
    if not transcript or len(transcript) > _MAX_TEXT_CHARS:
        raise ValueError("legacy context is empty or too long")
    call_id = "legacy-" + uuid.uuid4().hex
    now = time.time()
    parsed: list[tuple[str, str]] = []
    for line in transcript.splitlines():
        match = re.match(r"\s*(User|Assistant):\s*(.*)\s*$", line, re.IGNORECASE)
        if match and match.group(2).strip():
            parsed.append(("user" if match.group(1).lower() == "user" else "assistant", match.group(2).strip()))
    if not parsed:
        parsed = [("user", transcript)]
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO calls(call_id,status,started_at,updated_at,ended_at) VALUES(?,?,?,?,?)",
            (call_id, "completed", now, now, now),
        )
        for sequence, (role, text) in enumerate(parsed[-_MAX_TURNS_PER_CALL:]):
            conn.execute(
                "INSERT INTO turns(turn_id,call_id,sequence,role,text,created_at) VALUES(?,?,?,?,?,?)",
                (f"{call_id}:{sequence}", call_id, sequence, role, text[:_MAX_TEXT_CHARS], now),
            )
        turns = _turns(conn, call_id)
        summary = _summary(turns)
        conn.execute("UPDATE calls SET summary=? WHERE call_id=?", (summary, call_id))
        conn.execute(
            "DELETE FROM calls WHERE call_id IN (SELECT call_id FROM calls ORDER BY started_at DESC LIMIT -1 OFFSET ?)",
            (_MAX_CALLS,),
        )
        return _payload(conn, conn.execute("SELECT * FROM calls WHERE call_id=?", (call_id,)).fetchone()) or {}


def clear_context() -> None:
    with _db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM calls")
