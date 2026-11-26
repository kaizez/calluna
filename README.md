# Calluna

> Ever wanted Hermes to have a voice, using the ChatGPT subscription you already have?

Calluna gives a compatible Hermes Agent setup a one-tap browser voice client. A short recap carries the useful thread into your next call.

<p align="center">
  <img src="docs/images/calluna-live.png" width="320" alt="Calluna live voice screen" />
  <img src="docs/images/calluna-voices.png" width="320" alt="Calluna voice selection screen" />
</p>

## What it does

- Tap once to start a live voice call with Hermes.
- Uses Hermes Talk's ChatGPT subscription-backed GPT-Live integration. Calluna is the browser client and continuity layer, not a model or voice provider.
- Keeps a bounded recap between calls; clear saved context whenever you want.

## Setup

Requires Hermes Agent, the compatible Hermes Talk `talk-desktop` GPT-Live integration, and a ChatGPT subscription authorized through Hermes' Codex provider.

On the configured Hermes host:

```sh
VOICE_LIVE_PAGE_ORIGINS=http://127.0.0.1:8766 python3 live_server.py
```

Open `http://127.0.0.1:8766` on that host. The server binds to loopback by default. For remote browser access, use HTTPS and set `VOICE_LIVE_PAGE_ORIGINS` to the exact HTTPS origin.

## Privacy

Call recaps and turns stay in local SQLite on the Hermes host, capped at 8 calls and 120 turns per call; clear them from the Context tab. The service worker caches the app shell, not API or transcript responses. Keep credentials, TLS files, databases, and transcripts out of Git. This prototype is not an internet-facing multi-user service.

## Development

```sh
python3 -m unittest test_context_routes -v
```

## Credits and license

Calluna's original code is MIT-licensed. The bundled/adapted Hermes Talk and OpenClaw materials have separate notices; preserve [`NOTICE.md`](NOTICE.md) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) when redistributing.
