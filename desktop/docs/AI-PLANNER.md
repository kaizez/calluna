# Calluna Hermes planner

Calluna keeps simple commands on the local fast path. Goal-level requests now take the Hermes planner path:

```text
voice or typed goal
  -> Hermes planner (plan only; no desktop side effects)
  -> Calluna validates the returned capability steps
  -> local Windows UIA worker executes them
  -> existing Teach/Hint/Auto, confirmation, and verification gates
```

Hermes is used as the thinking layer, not as the Windows hands. The planner is explicitly instructed to return bounded JSON steps and never execute tools. Calluna validates every returned step against its allowlist before the task engine sees it. Invalid, unsafe, ambiguous, failed, or timed-out plans run nothing.

## Configuration

The packaged desktop runtime enables the planner by default and uses the private Tailnet bridge:

- `CALLUNA_HERMES_URL` — optional override, default `https://openclaw.tail6c9b9.ts.net:8766`
- `CALLUNA_HERMES_ORIGIN` — optional Origin override for the bridge allowlist
- `CALLUNA_HERMES_ENABLED=0` — disable goal planning and restore the deterministic-only boundary

The bridge must be reachable from the Windows PC over the Tailnet. The planner endpoint is the existing Hermes-backed `/delegate` bridge; it is used for a plan-only request and polled until the JSON plan is returned. No API key is embedded in the installer.

## Example

`open zen and go to Jellyfin` is expected to become a bounded plan such as:

1. open Zen
2. inspect controls
3. click the Jellyfin target

The final click remains subject to Calluna's normal Teach/Hint/Auto and confirmation rules. Calluna does not blindly execute Hermes prose, and it does not call a request complete without local verification.

## Verification

The Node suite covers planner parsing, plan validation, and routing into the normal task engine. The Hermes bridge was also exercised with the harmless goal `open zen and go to Jellyfin`; it returned a real bounded JSON plan with `open_app`, `discover`, and `click` steps. This proves the planner connection, not a real Windows action; Windows UAT is still required for the installed app.
