# Windows UAT

Nothing Windows-specific has been exercised off Windows: the tests use a mock
worker, and `worker/probe.ps1` has never been run. Treat this run as its first.

## Setup

1. Windows 10 or 11, x64.
2. Either unzip `Calluna-<version>-win-x64.zip` and run `Calluna.exe`, or from
   `desktop\` run `npm install` then `npm start`.
3. To produce the installer and portable exe, run `npm run dist:win` on Windows
   (output in `dist\`). The builds are unsigned, so SmartScreen will warn.

## Scripted run

    powershell -ExecutionPolicy Bypass -File scripts\uat-windows.ps1

With the ZIP build, copy `scripts\uat-windows.ps1` to the PC. The sidecar parse
check is skipped when `worker\probe.ps1` is not beside it.

Calculator and control names are for English Windows.

## Manual checks

- Tray icon is visible; left click toggles the overlay; Quit ends the app and no
  `powershell.exe` sidecar is left in Task Manager.
- Ctrl+Shift+Space brings the overlay back.
- Green ring sits exactly on the target, at 100% and 150% scaling, and on a
  second monitor. Clicks pass through it.
- Teach mode: click the highlighted control yourself; the task should complete.
- Repeat `click "Seven" in Calculator` five times with the level set to Auto.
  The fifth should run without a prompt.
- Open a sign-in page and ask to type into its password field: it must refuse.
- Stop button and tray "Stop current task" end a waiting task.
- A multi-step workflow in the app you actually care about (for example
  Jellyfin), judged by what is on screen, not by the feed.
- Kill the sidecar `powershell.exe` in Task Manager; the status should recover.
- Voice (`worker/speech.ps1` has never been run): press **Mic**, say "open
  notepad", and check Notepad opens. Say a goal ("open my latest invoice"): it
  must report that it needs planning. Stay silent, press **Stop mic** mid-way,
  and hide the overlay while listening: no `powershell.exe` for speech may remain.
  Repeat with microphone access for desktop apps switched off.

## Rollback

Quit from the tray, then uninstall (or delete the unzipped folder). Local state
lives in `%APPDATA%\Calluna`; delete it to reset routines.
