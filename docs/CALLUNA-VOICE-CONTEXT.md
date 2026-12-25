# Calluna voice and context decisions

Calluna keeps OpenSky's local-first `speak` extra and `speak_captions` setting as the default spoken-response path. Pocket TTS is optional: the engine reports `tts: unavailable (install opensky[speak])` rather than pretending that speech is available, while captions remain visible. The speaker boundary is exercised by tests without requiring an audio device.

GPT-live is not the default action loop. A live voice session would add latency and change the existing OpenSky safety/action flow; it may be evaluated later as an explicitly selected conversational mode, but this slice does not claim support for it.

The Kaori/Hermes context pack is explicit, local, bounded, redacted, and treated as untrusted data. It stores aliases (such as Jellyfin and Folia), meanings, infrastructure facts, tool names, preferences, and short summaries only. It does not persist screenshots, raw transcripts, credentials, or arbitrary history.
