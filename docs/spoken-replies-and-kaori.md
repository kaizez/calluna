# Spoken replies and Kaori context

This repository is [Opensky 0.9.14](https://github.com/saadkamal/opensky/releases/tag/v0.9.14) with two additions.

## Spoken replies

Opensky reads the final reply of the AI aloud, with a voice that comes with Windows or macOS. It is on from the start and needs no key, download or setup. Type `kaori speech off` or `kaori speech on` in the bar.

- It speaks after the usual pipeline has finished. It can't start, change or confirm an action.
- While it talks, the AI hears silence instead of your microphone, so it can't answer itself. You can't interrupt by voice: press Stop, or type.
- It doesn't speak when the result of an action couldn't be checked, or for local commands such as scrolling.
- Linux isn't set up for it, and no Linux download is published here.

**GPT Live isn't part of Opensky 0.9.14, and none was added.** The OpenAI Realtime connection answers in text. Gemini Live sends audio that Opensky doesn't play, and that is unchanged.

## Kaori context

A short list of what your words mean, so that “open Jellyfin” and “open Folia” are understood on a new install. No addresses are shipped.

| Type in the bar | Result |
| --- | --- |
| `kaori remember NAME means MEANING` | Save or replace an entry |
| `kaori recall NAME` | Show matching entries |
| `kaori list` | Show all entries |
| `kaori forget NAME` | Remove an entry, shipped ones too |

These commands are typed. They run on your computer and never reach the AI.

The list is added to the preferences sent with your connection, so **the AI you chose receives every entry**. It is stored in `kaori-context.json` next to the preferences, with at most 40 saved entries of 200 characters each. Entries that look like passwords, keys or tokens are refused, and addresses lose their sign-in details, query and fragment. That check can't recognise every secret, so don't type one.

## Updates

Update checks go to [this repository's releases](https://github.com/kaizez/calluna/releases), not Opensky's, so an update can't remove these additions. The downloads here aren't code signed, so Windows SmartScreen warns before the first install.
