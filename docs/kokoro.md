# A more natural voice with Kokoro

Opensky can read its replies with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), a natural voice that runs on your computer. It works offline once installed, and the words it reads are never sent anywhere. It is optional, and only in the Windows app (x64).

## Install

Press **Voice** on the bar, then **Set up Kokoro**. Or type this in the bar:

```
kaori voice install
```

This downloads 354 MB from one fixed revision of [csukuangfj/kokoro-multi-lang-v1_0](https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0), the [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html) conversion of Kokoro. Every file is checked against a SHA-256 checksum before it’s used. Nothing is downloaded at any other time.

`kaori voice status` shows the progress. `kaori voice cancel` stops it, and `kaori voice install` carries on from where it stopped, also after a restart.

## Choose

| Type                           | What happens                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `kaori voice provider auto`    | The default. Kokoro for English and Chinese when installed, otherwise the computer’s voice |
| `kaori voice provider kokoro`  | The same, saved as your choice. The computer’s voice still covers what Kokoro can’t        |
| `kaori voice provider windows` | Always the computer’s voice                                                                |
| `kaori voices`                 | Lists the voices of both                                                                   |
| `kaori voice bella`            | Another English voice. The default is `af_bella`, a woman’s voice                          |
| `kaori voice zf_xiaoyi`        | Another Chinese voice. The default is `zf_xiaoxiao`                                        |
| `kaori voice auto`             | Back to the default voices                                                                 |
| `kaori speech off`             | No spoken replies at all                                                                   |

Names start with `af_` or `am_` (American woman or man), `bf_` or `bm_` (British), `zf_` or `zm_` (Chinese). A mostly English reply with a few Chinese words is read by the English voice.

## What to expect

- Kokoro makes a reply sentence by sentence, so there’s a short wait before it starts, longer the first time and after ten quiet minutes. The microphone stays muted from then until the reply has been heard.
- The model takes several hundred MB of memory while it’s loaded.
- If Kokoro fails or takes more than 20 seconds for a sentence, the computer’s voice reads the reply.

## Why Kokoro

| Voice              | Download    | How it sounds                                    |
| ------------------ | ----------- | ------------------------------------------------ |
| The computer’s own | None        | Often robotic                                    |
| Kokoro-82M         | 354 MB      | Natural, with English and Chinese                |
| Piper              | Small       | Faster, usually less natural                     |
| Qwen3-TTS 0.6B     | Much larger | Possibly better, and much slower to ship and run |

## Licences and removal

The Kokoro model is Apache-2.0. The app includes the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 1.13.8 runtime (Apache-2.0) and ONNX Runtime (MIT). That runtime has [eSpeak NG](https://github.com/espeak-ng/espeak-ng) built in to pronounce unfamiliar words, and eSpeak NG is GPL-3.0. Keep that in mind before redistributing the app. Version 2 of sherpa-onnx drops eSpeak NG and then skips such words, so it isn’t used.

To remove the voice, quit Opensky and delete the `voices` folder in `%APPDATA%\Opensky`.
