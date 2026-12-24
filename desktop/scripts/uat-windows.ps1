# Calluna Windows UAT. Start Calluna first, then run:
#   powershell -ExecutionPolicy Bypass -File scripts\uat-windows.ps1
# You approve each prompt in the overlay; this script cannot approve for you.
$ErrorActionPreference = 'Stop'
$results = @()
function Record($name, $ok) { $script:results += [pscustomobject]@{ Check=$name; Result=$(if ($ok) { 'PASS' } else { 'FAIL' }) }; Write-Host "$(if ($ok) { 'PASS' } else { 'FAIL' })  $name" }
function Ask($question) { return (Read-Host "$question [y/n]") -eq 'y' }

# 1. The sidecar script must parse under this PowerShell.
$probe = Join-Path $PSScriptRoot '..\worker\probe.ps1'
if (Test-Path $probe) {
  $tokens = $null; $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $probe), [ref]$tokens, [ref]$errors)
  Record 'probe.ps1 parses' ($errors.Count -eq 0)
  $reply = '{"id":1,"op":"ping"}' | powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe
  Record 'sidecar compiles and answers ping' (($reply -join "`n") -match '"ok":true')
}

$info = Get-Content (Join-Path $env:APPDATA 'Calluna\backend.json') -Raw | ConvertFrom-Json
$headers = @{ Authorization = "Bearer $($info.token)" }
function Get-Api($path) { Invoke-RestMethod -Uri "$($info.url)$path" -Headers $headers }
function Post-Api($path, $body) { Invoke-RestMethod -Method Post -Uri "$($info.url)$path" -Headers $headers -ContentType 'application/json' -Body (ConvertTo-Json $body -Compress) }
function Status-Of($block) { try { & $block | Out-Null; return 200 } catch { return [int]$_.Exception.Response.StatusCode } }

Record 'health' ((Get-Api '/v1/health').ok)
Record 'Windows worker available' ((Get-Api '/v1/capabilities').windowsWorker)
Record 'no token is refused (401)' ((Status-Of { Invoke-RestMethod "$($info.url)/v1/capabilities" }) -eq 401)
Record 'browser origin is refused (403)' ((Status-Of { Invoke-RestMethod "$($info.url)/v1/health" -Headers @{ Origin='https://example.com' } }) -eq 403)

function Run($name, $text, $expected, $question) {
  Write-Host "`n== $name : $text"
  $task = Post-Api '/v1/tasks' @{ text = $text }
  $deadline = (Get-Date).AddSeconds(180); $seen = 0; $current = $null
  while ((Get-Date) -lt $deadline) {
    $current = Get-Api "/v1/tasks/$($task.taskId)"
    foreach ($e in @($current.events | Where-Object { $_.sequence -gt $seen })) { Write-Host ("  {0,-12} {1}" -f $e.event, $e.message); $seen = $e.sequence }
    if ($current.status -ne 'running') { break }
    Start-Sleep -Milliseconds 500
  }
  $ok = $current.status -eq $expected
  # Lifecycle events alone are not proof: confirm what is on screen.
  if ($ok -and $question) { $ok = Ask "  $question" }
  Record $name $ok
}

Run 'launch app' 'open notepad' 'completed' 'Is Notepad open?'
Run 'focus app' 'focus notepad' 'completed' 'Is Notepad in front?'
Write-Host "`nUse an EMPTY Notepad tab: typing replaces the field's contents."
Read-Host 'Press Enter when ready' | Out-Null
Run 'text entry (approve in overlay)' 'type "calluna uat" in notepad' 'completed' 'Does Notepad show exactly: calluna uat ?'
Run 'navigate' 'go to example.com' 'completed' 'Is the browser showing example.com?'
Run 'multi-step semantic click (approve each)' 'open calculator then click "Seven" then click "Plus"' 'completed' 'Does Calculator show 7 +  ?'
Write-Host "`nFor the next check, click Cancel in the overlay."
Run 'declined action does nothing' 'click "Eight" in Calculator' 'blocked' 'Is the Calculator display unchanged?'
Run 'unknown app is blocked' 'open zzz-not-an-app' 'blocked' $null

Write-Host ''
$results | Format-Table -AutoSize
if ($results | Where-Object { $_.Result -eq 'FAIL' }) { exit 1 }
