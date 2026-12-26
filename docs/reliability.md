# Editable annotations, named targets and longer tasks

The AI you connect does the reasoning. Opensky is its hands and memory: it finds controls, keeps pinned annotations and task state, checks results and asks you first. There is still one model loop. None of this adds another.

## Changing pinned annotations

| Say or type | What happens |
| --- | --- |
| “Remove marker”, “delete that marker”, “unpin this” | Removes the one pinned mark. With several, Opensky lists them and asks which |
| “Delete the scoreboard marker” | Removes the one whose text matches |
| “Clear annotations”, “remove all markers” | Removes every mark |
| “I won, change the score to 3-1” | Changes the numbers in the one pinned mark that shows a score |
| “Change the marker to say Round 2” | Replaces the text of the one pinned mark |

These run on your computer and never become a click. “Delete the label” and the two “change” commands only count while a mark is pinned. Anything else about a mark goes to the AI, which has `mark_create`, `mark_update`, `mark_delete` and `mark_list`. It can change the text, shape, position and size. Colour can’t be changed. Every answer says whether the overlay really drew the change, and lists what is pinned.

With Gemini Live, Opensky acts on the words as they are transcribed. If the AI asks for a click before the words have arrived, the usual checks and questions are all that stands in its way.

## Named targets

A `target` step names a control, and Opensky looks for it in the window in front at that moment.

| Target | What Opensky looks for | What counts as done |
| --- | --- | --- |
| `message box` | The one text box at the bottom of the WhatsApp window, not the search box | A Send button is showing after the text was typed |
| `self chat` | The one control in the chat list marked (You) or Message yourself | A box to write in appears. The header still has to say whose chat it is |
| `send` | The one button named Send, never a link | The Send button is gone and the box is still there |
| `close popup` | Not now, No thanks, Maybe later, Skip or Dismiss. Otherwise OK or Close, never a window’s own Close | That button is gone |

**When the message box isn’t named.** WhatsApp can show a box that its controls don’t list. Opensky then says only that the box was not found, never that the chat is closed. The AI may point at the box on its newest picture by adding `x` and `y` to the `message box` target. That point is used only if WhatsApp is in front, the point is in the bottom of its window and no named control is there. It is clicked with the usual question, and text follows only if Windows reports that a box of that size at that point now has the keyboard. If the controls can’t confirm the text afterwards, the AI compares it on the picture and doesn’t type it again. A spot that failed isn’t clicked again. After two failed points, or five lookups without one, nothing more is sent and you are told what is blocked.

**When the chat is only a row in the list.** The AI uses `self chat`. WhatsApp often doesn’t list its rows as controls, so the AI may give `x` and `y` of the row it sees. That point is used only if WhatsApp is in front, it is in the chat list on the left and no named control is there. It is clicked with the usual question. A spot that did nothing isn’t clicked again. After two failed points, or five tries, you are told that WhatsApp is open but the chat isn’t selected. The AI can also search for the name with the keyboard before that.

**The window and the chat are kept apart.** A chat or box that can’t be found never means that WhatsApp isn’t visible. If a reply says that it can’t be seen or opened, Opensky looks at the windows again, for about three seconds at most, and replaces the reply if the window is there (English replies only). It can only list windows behind others on Windows.

The click goes the usual way: the same questions, the same checks, sent once. Sending is always marked as sending, so it asks unless you chose **Never**. `close popup` won’t touch a window that offers Cancel, Yes, Delete, Allow and the like, and never answers a default-browser prompt with OK or Close. It does not press **Try again**, which could repeat whatever failed.

**Limits.** Opensky never reads what is in a text box, so it can’t compare the words. The AI checks them on the picture, and the question before sending is yours. It can’t read which chat is open either: the AI reads the header on its picture and marks it as your own chat, and Opensky keeps that apart from finding, focusing, typing and sending. A reply that then says the chat never opened is replaced with what was actually reached (English replies only). The targets need Windows, where text boxes are known, and the WhatsApp desktop app. They have been tested with stand-in windows, not with WhatsApp itself.

## Longer tasks

Opensky keeps the words of your request, the number of steps and whether the last one could be checked, and sends that back with each result. After three steps in a row that couldn’t be confirmed (finding the message box has its own limit, above), nothing more is sent for that request and the AI is told to say what is blocked. The state is in memory only and goes with the next request.

An app or shortcut that Opensky doesn’t have no longer ends a Gemini Live request with **That didn’t work**. The AI is told why, and may correct it twice.

## Zen, Chrome and missing apps

On Windows, “Zen”, “Zen Browser” and “Zen Browser.exe” open only `zen.exe` from `Zen Browser` in Program Files or your local app data. Chrome names open only Chrome. If your request names one browser, the AI can’t open another one or the default browser. If the app isn’t there, nothing is opened and you are told.
