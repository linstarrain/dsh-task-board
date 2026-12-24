param(
  [string]$Action = 'place',
  [string]$Title = 'DSH 任务看板',
  [string]$ProcessName = 'msedge',
  [string]$Side = 'auto',
  [int]$X = -999999,
  [int]$Y = -999999,
  [int]$Width = 0,
  [int]$Height = 0,
  [int]$Topmost = 1,
  [int]$FitSide = 0,
  [int]$TimeoutMs = 9000,
  [int]$IncludeHidden = 0
)

$script:IncludeHidden = ($IncludeHidden -eq 1)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class DshTaskBoardWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static bool Match(IntPtr h, string part, string procName, bool includeHidden) {
    if(!includeHidden && !IsWindowVisible(h)) return false;
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, sb.Capacity);
    string t = sb.ToString();
    if(t.IndexOf(part, StringComparison.Ordinal) < 0) return false;
    if(!string.IsNullOrEmpty(procName)) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      try {
        var p = System.Diagnostics.Process.GetProcessById((int)pid);
        if(!string.Equals(p.ProcessName, procName, StringComparison.OrdinalIgnoreCase)) return false;
      } catch { return false; }
    }
    return true;
  }
  public static IntPtr FindWindowByTitle(string part, string procName, bool includeHidden) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if(Match(h, part, procName, includeHidden)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindLargestWindow(string part, string procName, bool includeHidden) {
    IntPtr best = IntPtr.Zero;
    long bestArea = -1;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if(Match(h, part, procName, includeHidden)) {
        RECT r; GetWindowRect(h, out r);
        long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
        if(area > bestArea) { bestArea = area; best = h; }
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static IntPtr[] FindAllByTitle(string part, string procName, bool includeHidden) {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if(Match(h, part, procName, includeHidden)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@

function Get-Field($obj, [string]$name, $default) {
  if ($null -eq $obj) { return $default }
  if ($obj -is [System.Collections.IDictionary]) {
    if ($obj.Contains($name) -and $null -ne $obj[$name]) { return $obj[$name] }
    return $default
  }
  $p = $obj.PSObject.Properties[$name]
  if ($null -eq $p -or $null -eq $p.Value) { return $default }
  return $p.Value
}

function Get-Rect([IntPtr]$h) {
  $r = New-Object DshTaskBoardWin32+RECT
  [void][DshTaskBoardWin32]::GetWindowRect($h, [ref]$r)
  return [pscustomobject]@{ x = $r.Left; y = $r.Top; w = ($r.Right - $r.Left); h = ($r.Bottom - $r.Top) }
}

function Find-Target([string]$title, [string]$procName, [int]$timeout, [bool]$includeHidden) {
  $deadline = (Get-Date).AddMilliseconds($timeout)
  while ($true) {
    $h = [DshTaskBoardWin32]::FindWindowByTitle($title, $procName, $includeHidden)
    if ($h -ne [IntPtr]::Zero) { return $h }
    if ((Get-Date) -ge $deadline) { return [IntPtr]::Zero }
    Start-Sleep -Milliseconds 80
  }
}

function Invoke-HelperAction($req) {
  $act = [string](Get-Field $req 'Action' 'place')
  $title = [string](Get-Field $req 'Title' 'DSH 任务看板')
  $procName = [string](Get-Field $req 'ProcessName' 'msedge')
  $side = [string](Get-Field $req 'Side' 'auto')
  $x0 = [int](Get-Field $req 'X' -999999)
  $y0 = [int](Get-Field $req 'Y' -999999)
  $width = [int](Get-Field $req 'Width' 0)
  $height = [int](Get-Field $req 'Height' 0)
  $topmost = [int](Get-Field $req 'Topmost' 1)
  $fitSide = [int](Get-Field $req 'FitSide' 0)
  $timeoutMs = [int](Get-Field $req 'TimeoutMs' 9000)
  $inc = ([int](Get-Field $req 'IncludeHidden' 0) -eq 1)

  if ($act -eq 'closeall') {
    $all = [DshTaskBoardWin32]::FindAllByTitle($title, $procName, $true)
    foreach ($h in $all) { [void][DshTaskBoardWin32]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    return @{ ok = $true; closed = $all.Length }
  }

  if ($act -eq 'hide') {
    $h = Find-Target $title $procName 2500 $inc
    if ($h -eq [IntPtr]::Zero) { return @{ ok = $false; error = 'window not found'; action = 'hide' } }
    [void][DshTaskBoardWin32]::ShowWindow($h, 0)
    return @{ ok = $true; action = 'hide' }
  }

  if ($act -eq 'rect') {
    $h = Find-Target $title $procName 1600 $inc
    if ($h -eq [IntPtr]::Zero) { return @{ ok = $false; error = 'window not found'; action = 'rect' } }
    $r = Get-Rect $h
    return @{ ok = $true; action = 'rect'; x = $r.x; y = $r.y; width = $r.w; height = $r.h }
  }

  $waitMs = if ($act -eq 'place') { $timeoutMs } else { 2500 }
  $hwnd = Find-Target $title $procName $waitMs $inc
  if ($hwnd -eq [IntPtr]::Zero) {
    return @{ ok = $false; error = 'window not found'; action = $act; title = $title }
  }

  if ($act -eq 'focus') {
    [void][DshTaskBoardWin32]::ShowWindow($hwnd, 9)
    [void][DshTaskBoardWin32]::SetForegroundWindow($hwnd)
    if ($topmost -ge 0) {
      $ins = if ($topmost -eq 1) { [IntPtr](-1) } else { [IntPtr](-2) }
      [void][DshTaskBoardWin32]::SetWindowPos($hwnd, $ins, 0, 0, 0, 0, 0x0013)
    }
    $r = Get-Rect $hwnd
    return @{ ok = $true; action = 'focus'; x = $r.x; y = $r.y; width = $r.w; height = $r.h }
  }

  if ($act -eq 'topmost') {
    $ins = if ($topmost -eq 1) { [IntPtr](-1) } else { [IntPtr](-2) }
    $ok = [DshTaskBoardWin32]::SetWindowPos($hwnd, $ins, 0, 0, 0, 0, 0x0013)
    return @{ ok = [bool]$ok; action = 'topmost'; topmost = $topmost }
  }

  if ($act -eq 'place') {
    $r0 = Get-Rect $hwnd
    $screen = [System.Windows.Forms.Screen]::FromHandle($hwnd)
    $wa = $screen.WorkingArea
    $w = if ($width -gt 0) { $width } else { 320 }
    $h = if ($height -gt 0) { $height } else { 420 }
    $w = [Math]::Min($w, [Math]::Max(300, $wa.Width - 16))
    $h = [Math]::Min($h, [Math]::Max(320, $wa.Height - 16))
    if ($x0 -ne -999999 -and $y0 -ne -999999) {
      $x = $x0
      $y = $y0
    } else {
      $mainH = [DshTaskBoardWin32]::FindLargestWindow('DeepSeek Harness', '', $false)
      if ($mainH -eq [IntPtr]::Zero) {
        $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'DeepSeek Harness' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
        if ($p) { $mainH = [IntPtr]$p.MainWindowHandle }
      }
      if ($mainH -ne [IntPtr]::Zero) {
        $mr = Get-Rect $mainH
        $freeLeft = $mr.x - $wa.Left
        $freeRight = ($wa.Left + $wa.Width) - ($mr.x + $mr.w)
        if ($side -eq 'left') { $useLeft = $true }
        elseif ($side -eq 'right') { $useLeft = $false }
        else { $useLeft = ($freeLeft -gt $freeRight) }
        if ($fitSide -eq 1 -and $x0 -eq -999999) {
          $avail = if ($useLeft) { $freeLeft } else { $freeRight }
          if ($avail -gt 120) {
            $fit = [Math]::Max(420, $avail - 24)
            if ($w -gt $fit) { $w = $fit }
          }
        }
        if ($useLeft) { $x = $mr.x - $w - 12 } else { $x = $mr.x + $mr.w + 12 }
        $y = $mr.y + [int](($mr.h - $h) / 2)
        $free = if ($useLeft) { $freeLeft } else { $freeRight }
        if ($free -lt ($w + 24)) {
          # DSH 占满屏时，默认贴工作区右上角，别压聊天输入区
          $x = $wa.Left + $wa.Width - $w - 16
          $y = $wa.Top + 72
        }
      } else {
        $x = $wa.Left + [int](($wa.Width - $w) / 2)
        $y = $wa.Top + [int](($wa.Height - $h) / 2)
      }
    }
    $x = [Math]::Max($wa.Left + 8, [Math]::Min($x, $wa.Left + $wa.Width - $w - 8))
    $y = [Math]::Max($wa.Top + 8, [Math]::Min($y, $wa.Top + $wa.Height - $h - 8))
    $ins = if ($topmost -eq 1) { [IntPtr](-1) } else { [IntPtr](-2) }
    if (-not [DshTaskBoardWin32]::IsWindowVisible($hwnd)) { [void][DshTaskBoardWin32]::ShowWindow($hwnd, 5) }
    [void][DshTaskBoardWin32]::SetWindowPos($hwnd, $ins, $x, $y, $w, $h, 0x0060)
    [void][DshTaskBoardWin32]::SetForegroundWindow($hwnd)
    $r = Get-Rect $hwnd
    return @{ ok = $true; action = 'place'; x = $r.x; y = $r.y; width = $r.w; height = $r.h; topmost = $topmost; work = @{ left = $wa.Left; top = $wa.Top; width = $wa.Width; height = $wa.Height } }
  }

  return @{ ok = $false; error = 'unknown action'; action = $act }
}

if ($Action -eq 'serve') {
  try {
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  } catch {}
  [Console]::Out.WriteLine((@{ ok = $true; ready = $true } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq '') { continue }
    $id = $null
    try {
      $req = $line | ConvertFrom-Json
      if ($null -ne $req -and $null -ne $req.PSObject.Properties['id']) { $id = $req.id }
      if ($null -ne $req -and [string](Get-Field $req 'Action' '') -eq 'quit') { break }
      $res = Invoke-HelperAction $req
      if ($null -ne $id) { $res['id'] = $id }
    } catch {
      $res = @{ ok = $false; error = [string]$_.Exception.Message }
      if ($null -ne $id) { $res['id'] = $id }
    }
    try {
      [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 6))
      [Console]::Out.Flush()
    } catch { break }
  }
  exit 0
}

$req = @{
  Action = $Action; Title = $Title; ProcessName = $ProcessName; Side = $Side
  X = $X; Y = $Y; Width = $Width; Height = $Height; Topmost = $Topmost
  FitSide = $FitSide; TimeoutMs = $TimeoutMs; IncludeHidden = $IncludeHidden
}
$result = Invoke-HelperAction $req
[Console]::Out.WriteLine(($result | ConvertTo-Json -Compress -Depth 6))
if ($result['ok']) { exit 0 } else { exit 1 }