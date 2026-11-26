# Calluna

A browser-based live voice client for Hermes Agent, with bounded server-side context between calls.

## The problem

Live voice sessions can lose useful context when a call ends or the browser is interrupted. Calluna carries a short recap from the previous call into the next one, so the conversation can pick up without pretending to be a new voice engine or a new AI model.

## What it does

- Connects a browser voice interface to the Hermes Talk integration for live voice.
- Saves call turns and a compact recap in a local SQLite database on the Hermes host.
- Attaches the previous call's recap to the next live session.
- Keeps storage bounded (up to 8 calls and 120 turns per call) and provides a visible control to clear saved context.
- Keeps the app shell available offline; API responses and conversation content are not cached by the service worker.

Calluna is an early-stage integration, not a standalone voice provider. It relies on a correctly configured Hermes Agent environment and its compatible live-voice integration. Review the upstream notices before redistribution.

## Privacy and deployment

- The server binds to `127.0.0.1` by default. Keep it local unless you have deliberately configured and secured a trusted deployment.
- Set `VOICE_LIVE_PAGE_ORIGINS` to the exact origin serving the live page; context routes reject other origins.
- `API_SERVER_KEY`, optional profile names, TLS files, local databases, transcripts, and other runtime state belong in the local environment only. Never commit them.
- The SQLite database is created under `~/.calluna/` by default, with restrictive file and directory permissions where supported. Set `VOICE_CONTEXT_DB` to another local path if needed.
- The app can store a selected voice in the user's browser storage. That is runtime preference state, not included in this repository. The service worker caches only the app shell, not API or transcript responses.
- This prototype is not an internet-facing multi-user service. Do not expose it to an untrusted network without adding and testing appropriate authentication, transport security, and access controls.

## Development checks

Run the context-route tests from this directory:

```sh
python3 -m unittest test_context_routes -v
```

The tests use a temporary database and a local test origin.

## Upstream attribution

The bundled Hermes Talk integration includes material from TheSmokeDev/hermes-talk and related upstream work. Preserve `NOTICE.md` and `THIRD_PARTY_NOTICES.md` with redistributed copies. Calluna's original components are licensed under the MIT License; see [`LICENSE`](LICENSE).
