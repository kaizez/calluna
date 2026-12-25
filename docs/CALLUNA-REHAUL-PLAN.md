# Calluna OpenSky Rehaul Implementation Plan

> **For Hermes:** Implement against the imported OpenSky base, preserving its native agent loop and safety model.

**Goal:** Ship Calluna as a renamed OpenSky desktop agent with Codex subscription reasoning, optional TTS, Kaori/Hermes context, and fast local memory for user-specific app/infrastructure meanings.

**Architecture:** OpenSky remains the screen/voice/action engine. Codex remains an optional reasoning provider authenticated through the Codex CLI/device flow. A bounded Kaori context pack is injected into prompts, while a local SQLite/JSON memory layer stores only explicit, redacted user context and verified routines. TTS is local-first through OpenSky's speak extra; GPT-live is optional voice conversation, not the default action loop.

**Safety:** Calluna validates every model action through OpenSky's existing tools/safety layer. Context is bounded and redacted. Secrets, screenshots, raw transcripts, and credentials are never persisted by the new memory layer.

## Workstreams

1. Rename OpenSky product/package/installer/CLI-facing labels to Calluna without changing the engine architecture.
2. Keep and verify Codex subscription provider support; expose it as the default recommended provider for ChatGPT-plan users.
3. Keep local TTS as the default spoken response path and document optional GPT-live as a separate high-latency conversational mode.
4. Add a Kaori context-pack adapter with bounded JSON schema for aliases, app URLs, infrastructure facts, tools, preferences, and memory summaries.
5. Add fast local memory with explicit save/recall commands, redaction, bounded records, TTL/staleness, and verified routine lookup before model calls.
6. Inject active-window/selection context plus Kaori context and relevant memory into each model turn.
7. Add tests for rename, context redaction/bounds, memory save/recall, prompt injection, TTS availability, and Codex provider selection.
8. Build/package the renamed Windows app, run Python/Electron test suites, and publish only after verification.

## First UAT acceptance

- Installer and tray/bar say Calluna, not OpenSky.
- `open jellyfin` resolves to the configured Jellyfin URL/app meaning from context.
- `open folia` resolves to the configured Folia meaning from context.
- A spoken request receives a spoken local TTS reply when the speak extra is installed.
- Codex device auth is explicit and uses the existing Codex CLI; no API key or OAuth client ID is requested.
- Context can be saved and recalled quickly without sending the entire history every turn.
