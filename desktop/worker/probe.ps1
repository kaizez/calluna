# Calluna Windows UIA sidecar, adapted from Nus Desktop companion/src/win/probe.ps1
# (MIT, Copyright (c) 2026 Pranav Desu). https://github.com/potlakai/nus-desktop
# JSON lines in on stdin, JSON lines out on stdout. Actions are semantic (UIA
# patterns) except text entry, which may fall back to Unicode key input into a
# verified foreground control. No mouse input is ever synthesised.
# All coordinates are physical screen pixels.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CallunaWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512); return sb.ToString(); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static int[] Cursor() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }
  public static int[] Rect(IntPtr h) { RECT r; if (!GetWindowRect(h, out r)) return null; return new int[] { r.L, r.T, r.R, r.B }; }
  public static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }
  // Ctrl+A, then the text as Unicode key events, so typing replaces like SetValue.
  public static bool ReplaceText(string text) {
    var all = new INPUT[4 + text.Length * 2];
    all[0] = Key(0x11, 0, 0); all[1] = Key(0x41, 0, 0); all[2] = Key(0x41, 0, 2); all[3] = Key(0x11, 0, 2);
    for (int i = 0; i < text.Length; i++) { all[4 + i * 2] = Key(0, text[i], 4); all[5 + i * 2] = Key(0, text[i], 6); }
    return SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(INPUT))) == all.Length;
  }
}
"@

try { [void][CallunaWin]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { try { [void][CallunaWin]::SetProcessDPIAware() } catch {} }

Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$AE = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$Interactive = @{
  'Button'=1; 'MenuItem'=1; 'TabItem'=1; 'Hyperlink'=1; 'Edit'=1; 'Document'=1; 'ComboBox'=1;
  'CheckBox'=1; 'RadioButton'=1; 'ListItem'=1; 'TreeItem'=1; 'Slider'=1; 'SplitButton'=1; 'Spinner'=1
}
$Browsers = @{ 'msedge'=1; 'chrome'=1; 'firefox'=1; 'brave'=1 }

function Out-Line($obj) {
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 6))
  [Console]::Out.Flush()
}

function Clip($s) { $t = [string]$s; if ($t.Length -gt 160) { return $t.Substring(0, 160) }; return $t }

function Type-Name($el) {
  try { return ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') } catch { return '' }
}

function Rect-Of($el) {
  try {
    $r = $el.Current.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0 -or [double]::IsInfinity($r.X)) { return $null }
    return @{ x=[int]$r.X; y=[int]$r.Y; w=[int]$r.Width; h=[int]$r.Height }
  } catch { return $null }
}

# Toggle / selection / expansion state, used to verify that a click did something.
# Field values are never reported.
function State-Of($el) {
  $p = $null
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { return [string]$p.Current.ToggleState }
    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { return [string]$p.Current.IsSelected }
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { return [string]$p.Current.ExpandCollapseState }
  } catch {}
  return ''
}

function Describe($el, $id) {
  $name = ''; $auto = ''; $procId = 0; $password = $false
  try { $name = Clip $el.Current.Name } catch {}
  try { $auto = Clip $el.Current.AutomationId } catch {}
  try { $procId = [int]$el.Current.ProcessId } catch {}
  try { $password = [bool]$el.Current.IsPassword } catch {}
  return @{ id=$id; name=$name; type=(Type-Name $el); automationId=$auto; rect=(Rect-Of $el); pid=$procId; isPassword=$password; state=(State-Of $el) }
}

# Depth-first walk of the control view, bounded by count, depth and time.
# Returns descriptions and, in the same order, the live elements.
function Walk-Controls($hwnd, $max, $budgetMs) {
  $root = $AE::FromHandle([IntPtr][int64]$hwnd)
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $out = New-Object System.Collections.ArrayList
  $refs = New-Object System.Collections.ArrayList
  $stack = New-Object System.Collections.Stack
  $first = $null
  try { $first = $walker.GetFirstChild($root) } catch {}
  if ($first) { $stack.Push(@($first, 1)) }
  while ($stack.Count -gt 0 -and $out.Count -lt $max -and $sw.ElapsedMilliseconds -le $budgetMs) {
    $item = $stack.Pop(); $el = $item[0]; $depth = $item[1]
    $sib = $null
    try { $sib = $walker.GetNextSibling($el) } catch {}
    if ($sib) { $stack.Push(@($sib, $depth)) }
    $off = $false
    try { $off = [bool]$el.Current.IsOffscreen } catch {}
    if ($off) { continue }
    if ($Interactive.ContainsKey((Type-Name $el))) {
      $d = Describe $el ($out.Count + 1)
      if ($d.rect) { [void]$out.Add($d); [void]$refs.Add($el) }
    }
    if ($depth -lt 18) {
      $child = $null
      try { $child = $walker.GetFirstChild($el) } catch {}
      if ($child) { $stack.Push(@($child, ($depth + 1))) }
    }
  }
  return @{ elements=@($out.ToArray()); refs=@($refs.ToArray()) }
}

function Score-Name($candidate, $want) {
  if (-not $candidate) { return 0 }
  $c = $candidate.Trim().ToLowerInvariant(); $w = $want.Trim().ToLowerInvariant()
  if ($c -eq $w) { return 100 }
  if ($c.StartsWith($w)) { return 80 }
  if ($c.Contains($w)) { return 60 }
  return 0
}

# Re-find exactly the control that was approved; anything else means it changed.
function Resolve-Exact($req) {
  $w = Walk-Controls ([int64]$req.hwnd) 400 2000
  $hits = @()
  for ($i = 0; $i -lt $w.elements.Count; $i++) {
    $e = $w.elements[$i]
    if ($e.name -ceq [string]$req.name -and $e.type -eq [string]$req.type -and $e.automationId -ceq [string]$req.automationId) { $hits += $i }
  }
  if ($hits.Count -ne 1) { return $null }
  return $w.refs[$hits[0]]
}

function Process-Name($procId) {
  try { return (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { return '' }
}

function Window-Info($h) {
  $procId = [int][CallunaWin]::Pid($h)
  return @{ hwnd=[int64]$h; title=(Clip ([CallunaWin]::Title($h))); pid=$procId; process=(Process-Name $procId) }
}

# Visible, titled, reasonably sized top-level windows in z-order, not our own.
function List-Windows($ignore) {
  $out = @()
  $h = [CallunaWin]::GetTopWindow([IntPtr]::Zero); $guard = 0
  while ($h -ne [IntPtr]::Zero -and $guard++ -lt 1024 -and $out.Count -lt 60) {
    if ([CallunaWin]::IsWindowVisible($h) -and [CallunaWin]::Pid($h) -ne [uint32]$ignore) {
      $title = [CallunaWin]::Title($h); $r = [CallunaWin]::Rect($h)
      if ($title -and $title -ne 'Program Manager' -and $r -and (($r[2] - $r[0]) -gt 120 -or [CallunaWin]::IsIconic($h))) { $out += (Window-Info $h) }
    }
    $h = [CallunaWin]::GetWindow($h, 2)
  }
  return ,$out
}

# The window the user is working in: if our overlay is in front, the next one down.
function Get-Foreground($ignore) {
  $h = [CallunaWin]::GetForegroundWindow()
  if ($h -ne [IntPtr]::Zero -and [CallunaWin]::Pid($h) -ne [uint32]$ignore) { return Window-Info $h }
  $all = List-Windows $ignore
  foreach ($w in $all) { if (-not [CallunaWin]::IsIconic([IntPtr]$w.hwnd)) { return $w } }
  return @{ hwnd=0; title=''; pid=0; process='' }
}

function Focus-Window($hwnd) {
  $h = [IntPtr][int64]$hwnd
  if ([CallunaWin]::IsIconic($h)) { [void][CallunaWin]::ShowWindow($h, 9) }
  if ([CallunaWin]::GetForegroundWindow() -ne $h) {
    # An Alt tap lifts the Windows foreground lock for background processes.
    [CallunaWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [CallunaWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][CallunaWin]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 120
  }
  return ([CallunaWin]::GetForegroundWindow() -eq $h)
}

# Only Start menu entries can be launched: no paths, arguments or commands.
function Launch-App($name) {
  $want = ([string]$name).Trim()
  $apps = @(Get-StartApps | Where-Object { $_.Name -notlike 'Uninstall*' })
  $hits = @($apps | Where-Object { $_.Name -ieq $want })
  if (-not $hits.Count) { $hits = @($apps | Where-Object { $_.Name.ToLowerInvariant().Contains($want.ToLowerInvariant()) }) }
  if (-not $hits.Count) { return @{ launched=$false; reason='not_found' } }
  if (@($hits | Select-Object -ExpandProperty AppID -Unique).Count -gt 1) { return @{ launched=$false; reason='ambiguous' } }
  Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\' + $hits[0].AppID)
  return @{ launched=$true; appName=(Clip $hits[0].Name) }
}

# Host only, from a known browser's address bar. Chromium/Zen expose
# slightly different names depending on version and localisation, so prefer a
# named address control but fall back to a URL-looking Edit value.
function Browser-Url($hwnd) {
  $h = [IntPtr][int64]$hwnd
  if (-not $Browsers.ContainsKey((Process-Name ([int][CallunaWin]::Pid($h))))) { return @{ url=''; candidates=@() } }
  $root = $AE::FromHandle($h)
  $condition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $fallback = @()
  foreach ($edit in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
    $p = $null
    if (-not $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { continue }
    $value = [string]$p.Current.Value
    if (-not $value) { continue }
    $bare = ($value -replace '^[a-zA-Z]+://', '') -split '[/?#]' | Select-Object -First 1
    if ($edit.Current.Name -match 'address|search or enter|location|url|omnibox' -or $edit.Current.AutomationId -eq 'urlbar-input') {
      return @{ url=$bare; candidates=@($bare) }
    }
    if ($value -match '^[a-zA-Z][a-zA-Z0-9+.-]*://|^[^\s/]+\.[^\s/]+') { $fallback += $bare }
  }
  if ($fallback.Count) { return @{ url=$fallback[0]; candidates=@($fallback) } }
  return @{ url=''; candidates=@() }
}

function Invoke-Control($req) {
  $el = Resolve-Exact $req
  if (-not $el) { return @{ invoked=$false; reason='target_changed' } }
  $p = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return @{ invoked=$true; pattern='invoke' } }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return @{ invoked=$true; pattern='toggle' } }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return @{ invoked=$true; pattern='select' } }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $p.Expand(); return @{ invoked=$true; pattern='expand' } }
  return @{ invoked=$false; reason='no_pattern' }
}

function Read-Text($el) {
  $p = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { return [string]$p.Current.Value }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) { return [string]$p.DocumentRange.GetText(4000) }
  return $null
}

function Set-Text($req) {
  $el = Resolve-Exact $req
  if (-not $el) { return @{ matches=$false; reason='target_changed' } }
  if ($el.Current.IsPassword) { return @{ matches=$false; reason='sensitive' } }
  $text = [string]$req.text
  $p = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) {
    $p.SetValue($text)
  } else {
    if (-not (Focus-Window $req.hwnd)) { return @{ matches=$false; reason='not_foreground' } }
    $el.SetFocus()
    Start-Sleep -Milliseconds 80
    if (-not [System.Windows.Automation.Automation]::Compare($AE::FocusedElement, $el)) { return @{ matches=$false; reason='not_focused' } }
    if (-not [CallunaWin]::ReplaceText($text)) { return @{ matches=$false; reason='input_refused' } }
  }
  Start-Sleep -Milliseconds 150
  $now = Read-Text $el
  return @{ matches=[bool]($null -ne $now -and $now.TrimEnd() -ceq $text.TrimEnd()) }
}

function Handle($req) {
  $op = [string]$req.op
  $ignore = if ($req.ignorePid) { [uint32]$req.ignorePid } else { [uint32]0 }
  $hwnd = if ($req.hwnd) { [int64]$req.hwnd } else { [int64][CallunaWin]::GetForegroundWindow() }
  switch ($op) {
    'ping' { return @{ ok=$true; pid=$PID } }
    'fg' { return Get-Foreground $ignore }
    'win.list' { $w = List-Windows $ignore; return @{ windows=@($w) } }
    'win.focus' { return @{ focused=[bool](Focus-Window $hwnd) } }
    'win.close' { return @{ closed=[bool][CallunaWin]::PostMessage([IntPtr]$hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) } }
    'app.launch' { return Launch-App $req.name }
    'browser.url' { return Browser-Url $hwnd }
    'uia.list' {
      $max = if ($req.max) { [int]$req.max } else { 150 }
      $budget = if ($req.budgetMs) { [int]$req.budgetMs } else { 1200 }
      $w = Walk-Controls $hwnd $max $budget
      return @{ hwnd=$hwnd; elements=$w.elements }
    }
    'uia.find' {
      $want = [string]$req.name; $type = [string]$req.type
      $w = Walk-Controls $hwnd 400 1500
      $best = $null; $bestScore = 0; $count = 0
      foreach ($e in $w.elements) {
        $s = Score-Name $e.name $want
        if ($s -eq 0 -or ($type -and $e.type -ne $type)) { continue }
        if ($s -gt $bestScore) { $best = $e; $bestScore = $s; $count = 1 } elseif ($s -eq $bestScore) { $count++ }
      }
      return @{ element=$best; score=$bestScore; matches=$count }
    }
    'uia.focused' {
      if (-not (Focus-Window $hwnd)) { return @{ element=$null } }
      $el = $AE::FocusedElement
      if (-not $el -or $el.Current.ProcessId -ne [int][CallunaWin]::Pid([IntPtr]$hwnd)) { return @{ element=$null } }
      return @{ element=(Describe $el 0) }
    }
    'uia.frompoint' {
      $el = $AE::FromPoint((New-Object System.Windows.Point ([double]$req.x), ([double]$req.y)))
      $d = $null
      if ($el -and $el.Current.ProcessId -ne [int]$ignore) { $d = Describe $el 0 }
      return @{ element=$d; x=[int]$req.x; y=[int]$req.y }
    }
    'uia.invoke' { return Invoke-Control $req }
    'uia.setvalue' { return Set-Text $req }
    'watch.start' {
      $script:watch = @{ prev = [CallunaWin]::Down(1); downAt = $null }
      return @{ ok=$true; watching=$true }
    }
    'watch.stop' { $script:watch = $null; return @{ ok=$true; watching=$false } }
    default { return @{ error='unknown op' } }
  }
}

# Reports left-button releases at the point where the button went down.
function Poll-Watch() {
  $w = $script:watch
  $down = [CallunaWin]::Down(1)
  if ($down -and -not $w.prev) { $w.downAt = [CallunaWin]::Cursor() }
  if (-not $down -and $w.prev) {
    $c = if ($w.downAt) { $w.downAt } else { [CallunaWin]::Cursor() }
    Out-Line @{ ev='click'; x=$c[0]; y=$c[1] }
    $w.downAt = $null
  }
  $w.prev = $down
}

$script:watch = $null
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
Out-Line @{ ev='ready'; pid=$PID }
$task = $reader.ReadLineAsync()
while ($true) {
  if ($task.IsCompleted) {
    $line = $task.Result
    if ($null -eq $line) { break }
    if ($line.Trim().Length -gt 0) {
      $id = $null
      try {
        $req = ConvertFrom-Json -InputObject $line
        $id = $req.id
        $res = Handle $req
        $res.id = $id
        Out-Line $res
      } catch {
        # Exception text can contain paths or window content, so it stays here.
        Out-Line @{ id=$id; error='request failed' }
      }
    }
    $task = $reader.ReadLineAsync()
  }
  if ($script:watch) {
    try { Poll-Watch } catch { $script:watch = $null }
    Start-Sleep -Milliseconds 16
  } else {
    [void]$task.Wait(200)
  }
}
