# Calluna local agent

Calluna's critical action loop is local Node/Electron code:

`user text/voice → bounded screenshot + redacted foreground/UIA context → OpenAI-compatible multimodal provider → bounded tool calls → existing validated task engine → before/after evidence → repeat`

The provider is optional. Configure only through the process environment or an OS keychain adapter supplied by the host:

- `CALLUNA_AGENT_ENDPOINT=https://example.invalid/v1`
- `CALLUNA_AGENT_MODEL=vision-model`
- `CALLUNA_AGENT_KEY_REF=windows-keychain:calluna-agent`
- `CALLUNA_OPENAI_CLIENT_ID=` (required for Sign in with ChatGPT; intentionally no default)
- `CALLUNA_OPENAI_ISSUER=https://auth.openai.com` (exact issuer used for PKCE)
- `CALLUNA_HERMES_CONTEXT_URL=` (optional, explicitly configured context endpoint)

Calluna never places a key in the renderer, source, context pack, or screenshot. The `keyResolver` boundary is expected to read the referenced secret from Windows Credential Manager/DPAPI (or another OS keychain); no credentials are invented when it is absent.

### Sign in with ChatGPT

The renderer exposes an explicit **Sign in with ChatGPT** action. It opens the system browser and validates state, PKCE, and a loopback callback; no client secret is used. A registered `CALLUNA_OPENAI_CLIENT_ID` is required, and tokens must be supplied to the backend through the host OS token-store/keychain adapter. If either is unavailable, Calluna reports an explicit unavailable state and preserves the existing API-key/keyResolver fallback. Login never starts automatically. ChatGPT/Plus access depends on OpenAI eligibility and an approved app flow; do not assume it works without a client ID and Windows UAT.

Hermes context sync is optional and non-critical. It runs only when `CALLUNA_HERMES_CONTEXT_URL` is explicitly set, with bounded redacted JSON, timeout, and stale/unavailable states.

The local agent imports a bounded redacted context pack. A safe example has no secrets:

```json
{
  "version": 1,
  "status": "available",
  "updatedAt": 1760000000000,
  "tools": [{"name": "open_app", "description": "Open a Start-menu app"}],
  "infra": {"os": "Windows", "worker": "uia-local"},
  "memory": {"summary": "User prefers confirmation before sending"},
  "preferences": {"mode": "Teach"}
}
```

Packs are capped, recursively bounded, redacted by key and text, stored with user-only permissions, and marked `stale` or `unavailable` when they cannot be trusted. They are prompt context only, not authorization.

## Safety boundary

- Coordinate candidates are advisory annotations. They cannot become pixel clicks.
- UIA press/type and app/window/navigation tools are converted to `validateStep` requests and run through the existing confirmation and verification engine.
- Drag, scroll, shortcut, and unsupported model tools fail closed until a validated local worker capability exists.
- Stop, mouse/keyboard takeover, and `Ctrl+Shift+Esc` abort the local loop. The renderer reports takeover/stop state.
- Hermes remains an optional goal-planner escalation for the older pipeline. The local agent does not call Hermes for each action and does not require Hermes to execute a local action.
- Screenshots are bounded and held in memory for the loop; they are not written to the context pack.

## Windows UAT

On Windows, verify the PowerShell UIA worker, real screen capture, OS keychain resolver, OpenAI-compatible endpoint, confirmation prompts, `Ctrl+Shift+Esc`, mouse takeover, before/after verification, and click-through annotations at multiple DPI scales. Linux tests do not establish Windows UIA or keychain behavior.
