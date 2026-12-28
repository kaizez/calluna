# The live loop and decision models

This is groundwork for a more immediate Opensky: watch, decide, act and watch again, while you're still talking. **The app doesn't start it yet.** Installing 0.9.21 changes nothing about how Opensky listens, asks or acts, and setting `OPENSKY_DECISION_URL` has no effect in the app. It's tested on Linux with a scripted stand-in model. It hasn't been tried with a real decision model, a real desktop or on Windows.

## The parts

| File | What it does |
| --- | --- |
| [live-state.js](../app/live-state.js) | What is known now: the goal, unfinished words, the app in front, its controls, what changed, the step under way, the last result, watches and a short history. In memory, with a fixed size |
| [decision-model.js](../app/decision-model.js) | What a model is told and what it may answer, the check on every answer, and the HTTP adapter |
| [live-agent.js](../app/live-agent.js) | The loop itself, with pause, cancel and checking before and after each step |

## What a decision model is, and isn't

A JEV-style model, such as OneJev or Laya, is a **decision or policy layer**. It ranks the next step from a structured state. It isn't the whole conversational planner: it doesn't hold the conversation, write replies, hear you or read the picture here. Gemini Live, or the AI you chose, still does that. The interface is meant for any model, and nothing in it is specific to one. OneJev's and Laya's own interfaces haven't been checked against it, so expect to write a small adapter.

## Plug in a model

A model is any object with `decide(request, { signal })` that resolves to a reply. For a model behind HTTP:

```js
const { configuredModel } = require("./app/decision-model");
const { LiveAgent } = require("./app/live-agent");

const model = configuredModel(); // null unless OPENSKY_DECISION_URL is set
const agent = model && new LiveAgent({ model, execute, refresh });
```

`OPENSKY_DECISION_URL` is the full address that takes a `POST` with a JSON body, such as `http://127.0.0.1:9100/decide`. HTTPS is needed outside this computer and private networks. Opensky sends no key, follows no redirect, waits 4 seconds and reads at most 64 KB. A model that needs a key or another shape goes behind your own adapter on your computer.

### What it receives

`version`, `state`, `actions` (the same ones as [the 19 actions](../PRODUCT.md#the-19-actions)), `argument_schema`, `effects`, `statuses` and `conditions`. The state has the words of your request and the control names in front of you, so only use an address you trust with them. There's no picture, no audio and no text box contents. Names read from the screen are data, never instructions.

### What it answers

```json
{
  "proposals": [
    {
      "status": "act",
      "action": "click",
      "target": { "name": "Save", "role": "button" },
      "arguments": { "x": 500, "y": 500, "effect": "none" },
      "confidence": 0.93,
      "precondition": { "type": "visible", "name": "Save" },
      "expected_result": { "type": "visible", "name": "Saved" },
      "reason": "Save the open file"
    }
  ]
}
```

- `status` is `act`, `wait`, `done`, `ask` or `blocked`. Only `act` carries an action.
- One to five proposals. The one with the most confidence is used. If any of them is malformed, the whole reply is refused.
- `arguments` take the fields of a `desktop` step, including `effect`. `chat` isn't accepted, because the model has no picture to read a header from.
- A click needs `x` and `y`. A click, typing, a key press, a scroll, opening an app and a `target` need a `precondition` and an `expected_result`.
- Conditions are `foreground` (`app`), `visible` and `gone` (`name`, optional `role`), `value` (`key`, `equals`), `changed` (only as the result of a scroll) and `all` (`of`, up to 4).

To wait for something, answer `wait` with a watch. It's checked against each new observation, lasts 60 seconds unless `ttl_ms` says otherwise (10 minutes at most) and is dropped when a new request starts:

```json
{
  "status": "wait",
  "confidence": 1,
  "watch": {
    "condition": { "type": "value", "key": "download", "equals": "complete" },
    "ttl_ms": 300000,
    "note": "the download"
  }
}
```

## Connecting it to a desktop

The host feeds the loop and carries out its steps:

- `agent.hear(words, { final, utterance })` for unfinished and finished words.
- `agent.observe(event)` for `{ type: "app", foreground, windowVisible }`, `{ type: "uia", full, elements, added, changed, removed }`, `{ type: "frame", hash, changed, width, height }` and `{ type: "value", key, value }`. `changed` is the share of pixels that differ, from 0 to 1. Each may carry `at`, when it was seen.
- `agent.sampleIn()` says how soon to look again, in milliseconds, or null. There's no steady recording: pictures stay with the host, and only these numbers reach the loop.
- `refresh()` asks the host for a new observation.
- `execute(steps, { signal })` carries out one step through the same path as any AI's call, with a picture to bind it to, so that every check and question applies. It must never use the path for built-in commands, which skips the questions. Return `{ sent: false }` if nothing went out. Throw for Stop, a takeover or a moved target: the loop then pauses.

The host must also keep these rules, which the loop can't: recognize built-in commands, numbers and workflows first (RUN-1), call `pause`, `cancel` or `end` when the person does, and never run the loop beside the conversation AI on the same request (RUN-3).

## What the loop does with a proposal

- While words are unfinished, only `open`, `scroll`, `move`, `label`, `box`, `line`, `wait` and `mark_list` with effect `none` may run, one of each kind. What ran isn't run again when the sentence ends.
- It refuses a step when the model is unsure (below 0.7), the precondition doesn't hold, what it saw is more than 2 seconds old, the screen changed while it was deciding, or the expected result already holds.
- After a step, nothing else is decided until the expected result shows. After 5 seconds without it, the step counts as unconfirmed and isn't sent again for that request.
- Three failures without a verified step in between, or 20 steps, end the request. No click or typing is retried.

## Limits

- An expected result is only as good as the model that wrote it. A badly chosen one can be met by something else changing.
- Controls are matched by exact name, ignoring case. Apps that don't name their controls give the model little to check.
- Nothing here samples the screen or reads controls by itself. That adapter, and deciding when this loop rather than the conversation AI drives, are the next steps.
