# Calluna Desktop

Windows overlay assistant: Electron, a Node backend, and a local PowerShell UI
Automation sidecar. No Python, no `cua-driver`, no model calls. Adapted in part
from Nūs Desktop (MIT, see `NOTICE` and `LICENSE-NUS`).

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | run the app |
| `npm test` | tests (Linux or Windows, mock worker) |
| `npm run check` | syntax check |
| `npm run smoke` | start the real app, check it, exit. Headless Linux: `npm run smoke -- --ozone-platform=headless --disable-gpu` |
| `npm run dist:win` | NSIS installer and portable exe (Windows or x86-64 Linux) |
| `npm run dist:win:zip` | portable ZIP (also builds on arm64 Linux) |
| `npm run release:verify` | check `dist/` before uploading a release |

Builds are unsigned, so SmartScreen warns. Auto-update (installed NSIS build
only) is configured but **not live**: see [docs/RELEASE.md](docs/RELEASE.md).

## What you can type

`open notepad` · `focus notepad` · `go to example.com` · `click "Save" in Notepad`
· `type "hello" into "Text editor"` · `list controls`, joined with `then` (up to 5
steps). Anything else, including goals such as "open my latest invoice", is
reported as needing planning and nothing runs; there is no planner yet. Quote an
app name that reads like a sentence: `open "Dungeons and Dragons"`.

## Voice (Windows, not yet run on Windows)

**Mic** records one utterance with the built-in Windows recognizer
(`System.Speech`, on device) and submits the text like typed input. Low-confidence
results are dropped. It does not listen in the background, will not open the
microphone while a task is running, and cannot approve prompts. As with typing,
launch, focus and navigate run without a prompt, so a misheard name can act.

## Layout

    app.js, main.js     Electron entry, overlay, highlight ring, tray, IPC
    backend/            protocol, planner, pipeline, tasks, store, server, memory
    updater/            update state and policy, GitHub feed config
    worker/             probe.js/.ps1 (Windows actions), speech.js/.ps1 (voice)
    renderer/           overlay and highlight pages

Typed input, the HTTP API and voice all go through `backend/pipeline.js`. In
`backend/providers.js`, local Whisper and GPT voice remain interfaces only.

## Safety rules

- Clicking asks first, except in Auto for a routine verified at least four times
  on the same control, with a name that is not consequential (delete, send, pay…).
- Typing always asks, is single line (never presses Enter), **replaces** the
  field's contents, and refuses password and ID fields.
- Launch, focus and navigate run without a prompt. Launch only opens Start menu
  entries; navigation is http/https only.
- A step is `completed` only after a check. Otherwise it is `blocked`.
- Only the overlay can approve. The API can submit, watch and cancel.

## Teach, Hint, Auto

Each click routine earns its level from verified runs: Teach (0-1: click it
yourself or press "Do it for me"), Hint (2-3: approve), Auto (4+). The overlay
selector caps the level. A changed control or failed check resets to Teach.

## Local API

`backend.json` in `%APPDATA%\Calluna` holds the URL and a per-launch token.

    GET  /v1/health                 no token
    GET  /v1/capabilities, /v1/state
    POST /v1/tasks                  {"text": "open notepad", "correlation_id": "abc"}
                                    or {"capability": "open_app", "arguments": {"app": "notepad"}}
    GET  /v1/tasks/{id}             events so far
    GET  /v1/tasks/{id}/events      server-sent events, honours Last-Event-ID
    POST /v1/tasks/{id}/cancel

Set `CALLUNA_PORT` for a fixed port. Requests with an `Origin` header are refused.

## Optional memory

Set `CALLUNA_HINDSIGHT_URL` (https, or http on loopback), `CALLUNA_HINDSIGHT_BANK`
and optionally `CALLUNA_HINDSIGHT_API_KEY`. Completed task summaries (no typed
text) are retained, and recall runs when a target cannot be found. Unset, nothing
leaves the machine through this adapter.

## Known limits

- "Something changed in the window" is weak evidence: a clock or spinner can
  satisfy it. The API's `expect` argument checks for a named control instead.
- "Browser is on host X" is also true if it already was.
- Redaction is pattern based. Control names from other apps appear in the feed.
- Visual guidance uses UI Automation rectangles. Visual context can request a bounded in-memory thumbnail plus redacted foreground/UIA context; it does not enable coordinate clicking, and apps that expose no controls still cannot be driven.
- No coordinate clicking and no keyboard shortcuts yet.
