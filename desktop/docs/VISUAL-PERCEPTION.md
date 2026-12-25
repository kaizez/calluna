# Visual perception loop

Calluna's Nūs-inspired perception loop is deliberately bounded: request a temporary Electron desktop thumbnail, collect the current foreground window and UI Automation controls from the local Windows worker, redact the context packet, and optionally send that packet plus the thumbnail to the Hermes vision adapter. The thumbnail is a data URL held in memory only; it is never written to disk or treated as permission to act.

Calluna remains the local memory, safety, and execution layer. Its hot context and verified Teach/Hint/Auto routines stay local, and the existing confirmation and verification gates are unchanged. Hermes is an optional thinking/vision layer: it can describe the screen or help resolve visual ambiguity, but it never receives desktop authority and never bypasses the worker, planner, annotations, or confirmation flow.

`CALLUNA_HERMES_VISION_URL` enables the optional endpoint. Without it, the visual action returns an explicit `unavailable` state (`vision_not_configured`); transport failures return `escalated`. The current phase is live for Electron thumbnail capture, redacted UIA context, the adapter boundary, and renderer feedback. It does not claim a live vision model, screenshot persistence, coordinate clicking, or Windows UAT on non-Windows test hosts.
