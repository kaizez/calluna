# One push-to-talk utterance from the default microphone, recognized locally by
# the Windows speech recognizer (System.Speech). Writes JSON lines to stdout:
# {"ev":"listening"}, then {"ev":"result",...} or {"ev":"error",...}. No audio is
# saved or sent anywhere. speech.js kills this process to cancel.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Emit($message) {
  [Console]::Out.WriteLine(($message | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

$engine = $null
try {
  try {
    Add-Type -AssemblyName System.Speech
    $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
    $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  } catch { Emit @{ ev = 'error'; code = 'no_recognizer' }; exit 1 }
  try { $engine.SetInputToDefaultAudioDevice() }
  catch { Emit @{ ev = 'error'; code = 'no_microphone' }; exit 1 }

  $engine.EndSilenceTimeout = [TimeSpan]::FromSeconds(1)
  Emit @{ ev = 'listening' }
  # The argument is how long to wait for speech to begin.
  $result = $engine.Recognize([TimeSpan]::FromSeconds(8))
  if ($null -eq $result) { Emit @{ ev = 'error'; code = 'no_speech' } }
  else { Emit @{ ev = 'result'; text = $result.Text; confidence = [double]$result.Confidence } }
} catch {
  Emit @{ ev = 'error'; code = 'failed' }
  exit 1
} finally {
  if ($null -ne $engine) { $engine.Dispose() }
}
