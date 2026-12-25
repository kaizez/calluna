# Spoken replies and Kaori context

This repository is [Opensky 0.9.14](https://github.com/saadkamal/opensky/releases/tag/v0.9.14) with a few additions.

## Spoken replies

Opensky reads the final reply of the AI aloud, with a voice that comes with Windows or macOS. It is on from the start and needs no key, download or setup. Type `kaori speech off` or `kaori speech on` in the bar.

`kaori voices` lists the voices installed on this computer. `kaori voice NAME` chooses one, and part of the name is enough. `kaori voice auto` picks a natural-sounding one for the reply’s language where there is one. Only voices that run on this computer are used, so a reply is never sent to a voice service. A chosen voice that was removed is shown as not installed, and the automatic one is used.

- It speaks after the usual pipeline has finished. It can't start, change or confirm an action.
- While it talks, the AI hears silence instead of your microphone, so it can't answer itself. You can't interrupt by voice: press Stop, or type.
- It doesn't speak when the result of an action couldn't be checked, or for local commands such as scrolling.
- Linux isn't set up for it, and no Linux download is published here.

**GPT Live isn't part of Opensky 0.9.14, and none was added.** The OpenAI Realtime connection answers in text. Gemini Live sends audio that Opensky doesn't play, and that is unchanged.

## Kaori context

A short list of what your words mean and how replies should sound, shipped with every install: who you are, the reply style, Jellyfin, Folia, the wiki and the Telegram contact Jy. No addresses are shipped. One infrastructure note (`jellyfin host`) is kept on your computer for `recall` and `list`, and isn’t sent to the AI. The list is marked as untrusted data that can’t approve anything.

| Type in the bar | Result |
| --- | --- |
| `kaori remember NAME means MEANING` | Save or replace an entry |
| `kaori recall NAME` | Show matching entries |
| `kaori list` | Show all entries |
| `kaori forget NAME` | Remove an entry, shipped ones too |

These commands are typed. They run on your computer and never reach the AI.

The list is added to the preferences sent with your connection, so **the AI you chose receives every entry** except `jellyfin host`, up to 6,000 characters. It is stored in `kaori-context.json` next to the preferences, with at most 40 saved entries of 200 characters each. Entries that look like passwords, keys or tokens are refused, and addresses lose their sign-in details, query and fragment. Private network addresses, paths on your computer and embedded pictures are refused. That check can't recognise every secret, so don't type one.

## Annotations that stay

Say or type “pin this”, “make this permanent” or “keep it there until I say stop”, or ask for a mark that way (“highlight Send and keep it there”). “Clear annotations”, “stop”, Stop or Escape removes it. A single mark can also be [changed or removed](reliability.md). With Gemini Live, a spoken command takes effect when the AI finishes its turn.

## Updates

Update checks go to [this repository's releases](https://github.com/kaizez/calluna/releases), not Opensky's, so an update can't remove these additions. The downloads here aren't code signed, so Windows SmartScreen warns before the first install.
