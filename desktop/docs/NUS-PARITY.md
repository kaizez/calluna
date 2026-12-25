# Calluna NUS-parity foundation

Calluna keeps Hermes as the planner, Hindsight as optional memory, and the local Windows worker as the only hands. `backend/visual-context.js` captures bounded redacted UIA context and keeps only in-memory before/after thumbnails. A configured provider may return visual target candidates through `visual-target.js`; candidates are advisory and cannot bypass confirmation or verification.

`evidence.js` defines the before/after evidence boundary (`verified`, `blocked`, `vision-unavailable`). Task completion records a bounded walkthrough in the existing `hot-context.json` store; screenshots are never persisted. Routine fingerprints remain UIA-first and the store progresses Teach → Hint → Auto only after verified repeats, downgrading on failure. `explanation.js` emits redacted screen-aware explanations without screenshot OCR or secrets.

Voice uses the same pipeline. The local Whisper adapter (`backend/whisper.js`) is an explicit Windows runtime hook: it reports unavailable unless `CALLUNA_WHISPER_EXECUTABLE` points to an installed runtime. It does not synthesize audio or pretend a model is present. Windows speech remains the exercised transport.

Vision is fail-closed: no configured provider yields `vision-unavailable` / `vision_not_configured`, and no visual result performs an action by itself.
