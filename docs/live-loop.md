# The live agent

Opensky can act while you’re still talking: it watches the screen, lets a model decide the next step, does it, checks it and watches again. It’s **off** until you turn it on, and **no model weights come with it**. You can install [OneJev](#openjev-on-this-computer) on this computer, or point it at a model of your own.

It’s tested on Linux with scripted models and a stand-in desktop. **It hasn’t been tried on a real Windows desktop.**

## OpenJev on this computer

1. Open **Settings → Live agent → Install OpenJev**, read the size and license, and choose **Download 928 MB**.
2. It’s chosen for you if you had no live model. Otherwise choose **Use OpenJev**.
3. Turn **Live agent** on.

The model is [OneJev 1.6 0.8B](https://huggingface.co/OmniJev/OneJev1.6-0.8B) by the OmniJev team, Apache-2.0, in the [Q8_0 files by mradermacher](https://huggingface.co/mradermacher/OneJev1.6-0.8B-GGUF). It needs 4 GB of memory and 2 GB of free space. The Windows and Mac installers include the llama.cpp server that runs it. Linux packages don’t.

It’s a decision model: it gives a probability for each of a list of options. [onejev-model.js](../app/onejev-model.js) gives it one list of what could be done now (click a named control, open an app, scroll, press a key, type, wait, finish or ask) and reads the probabilities the way [OneJev’s llama.cpp backend](https://github.com/OmniJev/OneJev) does. For typing it then asks which words, and for a click what the click would cause. The step’s confidence is the model’s probability, with the two multiplied for typing, and below 0.7 Opensky asks instead of acting. The host writes what should be seen afterwards, since the model can’t: a toggle flips, the list of controls changes, or another app comes to the front. A list that changed for another reason also counts, so a click is never offered twice for one request.

**It isn’t instant.** Speech recognition, the model (one or two passes, on the processor) and the safety checks all come before a step. On a Raspberry Pi 5, a click took about 3 to 6 seconds of model time with six controls on screen; more controls take longer. It hasn’t been timed on Windows, and its accuracy hasn’t been measured beyond a few sample screens. **Let it see the screen** adds more time.

**It understands less than a chat model.** It’s small, chiefly trained and tested in English, and can only choose what’s on the list. It asks when it isn’t sure.

## Use your own model

1. Run a model that answers over HTTP, on this computer, your network or a server over HTTPS.
2. In Opensky, open **Settings → Live agent → Live model**. Enter the address, the model’s name, a key if it needs one and the format. Choose **Save**.
3. Turn **Live agent** on.

| Format      | Address                                                                         | What it must speak                                                                              |
| ----------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **OpenAI**  | The base, such as `http://127.0.0.1:11434/v1`, or the full `…/chat/completions` | OpenAI-compatible Chat Completions, such as Ollama, LM Studio or vLLM. A model name is required |
| **Opensky** | The full address that takes the request, such as `http://127.0.0.1:9100/decide` | [The contract below](#the-contract)                                                             |

Or set environment variables before starting Opensky. They win over Settings: `OPENSKY_DECISION_URL`, `OPENSKY_DECISION_FORMAT` (`openai` or `proposals`, guessed from an address ending in `/v1`), `OPENSKY_DECISION_MODEL` and `OPENSKY_DECISION_KEY`. You still turn **Live agent** on in Settings.

Without a model the page says **Live model not configured**, and Opensky works as it always has, with your AI. It also does that with **One window only** on, on Wayland-only setups and while a workflow is being learned.

**Choose a quick model.** Opensky waits 4 seconds for the Opensky format and 12 for OpenAI. A slow model means slow actions, and the screen may have changed by the time it answers.

## Voice

| Your AI                                      | Who turns speech into words                                           | Unfinished words                                                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Gemini Live, with a Google or OpenRouter key | Google. It gets no screen, and its replies and tool calls are ignored | Google sends fragments as you talk. Through OpenRouter, only finished sentences arrive                                |
| Anything else, or none                       | Whisper on this computer (included on Windows and Mac)                | Only for the first three seconds or so of a sentence, and only if this computer transcribes a clip in under 2 seconds |

Typing in the bar works too, and counts as finished words.

## What happens right away, and what waits

| While you’re still talking                                                       | After you finish        | Always asks first                                                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Move the pointer, scroll, open a listed app, draw a mark, wait. One of each kind | Clicks, keys and typing | Typing, **Send**, keys that need review, anything declared to pay, delete, run, send, move or agree, clicks such as **Shut down**, **Restart** or **Sign out**, and a click that no named control identifies |

“Right away” means without waiting for the sentence to end, not instantly: Opensky first looks at the screen and waits for the model. The other questions follow [**Ask before**](../PRODUCT.md#asking-first), except that **Never** counts as **Only when it matters** here. A “no” ends the request.

## Pause, cancel and end

The bar’s **Pause**, **Resume** and **End session** work as always. **Settings → Live agent** shows the current request and has **Pause** and **Cancel task**. New words replace the request. After a takeover or a step that failed, it pauses with the request kept until you resume or say something else.

Built-in commands, numbers and workflows run on this computer as before, without the model.

## Try it without a desktop

The harness runs the app’s controller and `main.js` with a scripted model and a stand-in desktop. Nothing is clicked or typed.

```sh
TMPDIR=/tmp node --test test/live-app.test.js test/live-agent.test.js test/decision-model.test.js test/onejev.test.js test/onejev-model.test.js
```

The scripted model is in [test/fixtures](../test/fixtures/fake-decision-model.js). It’s for tests only, and the app never uses it.

## The parts

| File                                                                               | What it does                                                          |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [live-controller.js](../app/live-controller.js)                                    | Runs the loop in the app: when to look, what to say, pause and cancel |
| [live-agent.js](../app/live-agent.js)                                              | The loop, with the checks before and after each step                  |
| [live-state.js](../app/live-state.js)                                              | What is known now, in memory, with a fixed size                       |
| [live-observe.js](../app/live-observe.js)                                          | The app in front, its controls, how much the picture changed          |
| [live-ears.js](../app/live-ears.js)                                                | Unfinished and finished words from this computer’s speech to text     |
| [decision-model.js](../app/decision-model.js)                                      | What a model is told and may answer, and both HTTP adapters           |
| [onejev.js](../app/onejev.js), [onejev-model.js](../app/onejev-model.js)           | Installing and serving OneJev, and reading its choices                |
| [live-config.js](../app/live-config.js), [live-desktop.js](../app/live-desktop.js) | The saved model, and the steps that always ask                        |

A step is carried out by `liveStep` in [main.js](../app/main.js): it takes a fresh picture, checks that the place the model chose hasn’t changed, and sends the step through the same binding, checks and questions as any AI’s call.

## The contract

A model is given `version`, `state`, `actions` ([the 19 actions](../PRODUCT.md#the-19-actions)), `argument_schema`, `effects`, `statuses` and `conditions`. With the OpenAI format, that is the user message as JSON, after a system message that explains it, and the reply’s content must be the JSON object below, alone or in one code fence.

A JEV-style policy model ranks the next step from structured state. It’s a decision layer: it doesn’t hold a conversation, hear you or read the picture. To use one with another interface, put a small adapter on your computer that takes the request by `POST` and answers in this shape:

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
- One to five proposals. The one with the most confidence is used. If any is malformed, the whole reply is refused.
- `arguments` take the fields of a `desktop` step, including `effect`. `chat` isn’t accepted, because the model has no picture to read a header from.
- A click needs `x` and `y`. A click, typing, a key press, a scroll, opening an app and a `target` need a `precondition` and an `expected_result`.
- Conditions are `foreground` (`app`), `visible` and `gone` (`name`, optional `role`), `value` (`key`, `equals`), `changed` (only as the result of a scroll) and `all` (`of`, up to 4). The host reports the values `keyboard` (`text box` or `not a text box`) and `last_step_result`.

To wait for something, answer `wait` with a watch. It’s checked against each new observation, lasts 60 seconds unless `ttl_ms` says otherwise (10 minutes at most) and is dropped when a new request starts:

```json
{
  "status": "wait",
  "confidence": 1,
  "watch": {
    "condition": { "type": "visible", "name": "Open folder" },
    "ttl_ms": 300000,
    "note": "the download"
  }
}
```

## Limits

- The model has no picture. Apps that don’t name their controls give it little to go on. Only the first controls of a window are listed.
- Controls are matched by exact name, ignoring case. An expected result is only as good as the model that wrote it.
- A step is refused when the model is unsure (below 0.7), the precondition doesn’t hold, what it saw is more than 2 seconds old, the screen changed while it was deciding, or the expected result already holds. A screen that never stops moving, such as video, can stop it from acting.
- After a step, nothing else is decided until the expected result shows. After 5 seconds without it, the step counts as unconfirmed and isn’t sent again for that request.
- Three failures without a verified step, 20 steps, 200 decisions or 30 seconds with nothing to do end a request. No click or typing is retried.
- There’s no listening to the computer’s own sound.
- The request isn’t saved. It’s gone when Opensky quits.
