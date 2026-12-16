# Long-running helper started by server.py. Reads one JSON command per line on stdin and writes one
# JSON reply per line on stdout. Gives the deck: speaker volume/mute, microphone mute, and
# "now playing" + play/pause/next/previous for any media app (Spotify, browsers, ...) through
# Windows' own media controls, which is what the volume flyout uses.
$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false

Add-Type -Language CSharp @"
using System;
using System.Runtime.InteropServices;

namespace DeckAudio {
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
    int GetChannelCount(out int c);
    int SetMasterVolumeLevel(float db, IntPtr ctx); int SetMasterVolumeLevelScalar(float v, IntPtr ctx);
    int GetMasterVolumeLevel(out float db); int GetMasterVolumeLevelScalar(out float v);
    int SetChannelVolumeLevel(uint ch, float db, IntPtr ctx); int SetChannelVolumeLevelScalar(uint ch, float v, IntPtr ctx);
    int GetChannelVolumeLevel(uint ch, out float db); int GetChannelVolumeLevelScalar(uint ch, out float v);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, IntPtr ctx); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
  }
  [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Explicit)] struct PropVariant { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr ptr; [FieldOffset(16)] public IntPtr pad; }

  [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out int c); int GetAt(int i, out PropertyKey k);
    int GetValue(ref PropertyKey k, out PropVariant v);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    int OpenPropertyStore(int access, out IPropertyStore store);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
  }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    int GetCount(out int n);
    int Item(int i, out IMMDevice dev);
  }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devs);
    int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

  // Undocumented but long-stable interface Windows' own Sound settings use to change the default device.
  [Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr f);
    int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, int d, IntPtr f);
    int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id);
    int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr a, IntPtr b);
    int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, int d, IntPtr a, IntPtr b);
    int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr a);
    int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr m);
    int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr m);
    int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr k, IntPtr v);
    int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr k, IntPtr v);
    int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
  }
  [ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")] class CPolicyConfigClient { }

  public class DeviceInfo { public string id; public string name; public string desc; public string iface; public bool isDefault; public bool isComms; }

  public static class Devices {
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
    static string Prop(IPropertyStore st, string fmtid, int pid) {
      var k = new PropertyKey { fmtid = new Guid(fmtid), pid = pid }; PropVariant v;
      if (st.GetValue(ref k, out v) != 0) return "";
      string s = (v.vt == 31 && v.ptr != IntPtr.Zero) ? Marshal.PtrToStringUni(v.ptr) : "";
      PropVariantClear(ref v);
      return s;
    }
    static string DefaultId(IMMDeviceEnumerator en, int flow, int role) {
      IMMDevice d; string id = null;
      if (en.GetDefaultAudioEndpoint(flow, role, out d) == 0 && d != null) d.GetId(out id);
      return id;
    }
    // flow: 0 = outputs, 1 = inputs. Only devices that are enabled and plugged in.
    public static DeviceInfo[] List(int flow) {
      var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
      IMMDeviceCollection col; Marshal.ThrowExceptionForHR(en.EnumAudioEndpoints(flow, 1, out col));
      string def = DefaultId(en, flow, 0), comms = DefaultId(en, flow, 2);
      int n; col.GetCount(out n);
      var list = new DeviceInfo[n];
      for (int i = 0; i < n; i++) {
        IMMDevice d; col.Item(i, out d);
        string id; d.GetId(out id);
        IPropertyStore st; d.OpenPropertyStore(0, out st);
        list[i] = new DeviceInfo {
          id = id,
          name  = Prop(st, "a45c254e-df1c-4efd-8020-67d146a850e0", 14), // "Speakers (Realtek Audio)"
          desc  = Prop(st, "a45c254e-df1c-4efd-8020-67d146a850e0", 2),  // "Speakers"
          iface = Prop(st, "026e516e-b814-414b-83cd-856d6fef4822", 2),  // "Realtek Audio"
          isDefault = id == def, isComms = id == comms };
      }
      return list;
    }
    // Make a device the default for everything: games/music (console, multimedia) and calls (communications).
    public static void SetDefault(string id) {
      var pc = (IPolicyConfig)(new CPolicyConfigClient());
      for (int role = 0; role <= 2; role++) Marshal.ThrowExceptionForHR(pc.SetDefaultEndpoint(id, role));
    }
  }

  public static class Endpoint {
    // flow: 0 = speakers (render), 1 = microphone (capture). role: 0 = console, 2 = communications.
    static IAudioEndpointVolume Get(int flow, int role) {
      var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
      IMMDevice dev;
      if (en.GetDefaultAudioEndpoint(flow, role, out dev) != 0 || dev == null) return null;
      Guid iid = typeof(IAudioEndpointVolume).GUID; object o;
      Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
      return (IAudioEndpointVolume)o;
    }
    public static bool HasDevice(int flow) { return Get(flow, 0) != null; }
    public static float GetVolume(int flow) { float v = 0; var e = Get(flow, 0); if (e != null) e.GetMasterVolumeLevelScalar(out v); return v; }
    public static void SetVolume(int flow, float v) {
      var e = Get(flow, 0); if (e == null) return;
      e.SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, v)), IntPtr.Zero);
    }
    public static bool GetMute(int flow) { bool m = false; var e = Get(flow, 0); if (e != null) e.GetMute(out m); return m; }
    public static void SetMute(int flow, bool m) {
      // Apply to the default device and the default *communications* device (what Discord/Teams use).
      for (int role = 0; role <= 2; role += 2) { var e = Get(flow, role); if (e != null) e.SetMute(m, IntPtr.Zero); }
    }
  }
}
"@

# ---- Windows media controls (WinRT) -------------------------------------------------------------
$media = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  function Wait-WinRt($op, [Type]$type) {
    $t = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    [void]$t.Wait(3000)
    $t.Result
  }
  $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  $media = Wait-WinRt ($mgrType::RequestAsync()) $mgrType
} catch { $media = $null }

# $target: '' / 'all' = whatever Windows considers current; otherwise only sessions from that app
# (matched against the app id, e.g. 'spotify' matches Spotify.exe).
function Get-MediaSession($target) {
  if (-not $media) { return $null }
  if ($target -and $target -ne 'all') {
    return @($media.GetSessions()) | Where-Object { $_.SourceAppUserModelId -match [regex]::Escape($target) } | Select-Object -First 1
  }
  $s = $media.GetCurrentSession()
  if (-not $s) {
    # No "current" session: pick one that's playing, else the first.
    $all = @($media.GetSessions())
    $s = ($all | Where-Object { $_.GetPlaybackInfo().PlaybackStatus -eq 'Playing' } | Select-Object -First 1)
    if (-not $s) { $s = $all | Select-Object -First 1 }
  }
  $s
}

function Get-MediaInfo($target) {
  $s = Get-MediaSession $target
  if (-not $s) { return $null }
  $p = Wait-WinRt ($s.TryGetMediaPropertiesAsync()) $propsType
  $app = $s.SourceAppUserModelId -replace '\.exe$', '' -replace '^.*!', ''
  $playing = ($s.GetPlaybackInfo().PlaybackStatus -eq 'Playing')
  # Song position: Windows gives the position at the moment the app last reported it,
  # so add the time since then while it's playing.
  $tl = $s.GetTimelineProperties()
  $pos = $tl.Position.TotalSeconds
  if ($playing -and $tl.LastUpdatedTime.Year -gt 2000) {
    $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
  }
  $dur = ($tl.EndTime - $tl.StartTime).TotalSeconds
  if ($dur -gt 0 -and $pos -gt $dur) { $pos = $dur }
  @{ title = "$($p.Title)"; artist = "$($p.Artist)"; album = "$($p.AlbumTitle)"; app = $app
     playing = $playing; position = [Math]::Round($pos, 2); duration = [Math]::Round($dur, 2) }
}

function Invoke-Media($cmd, $target) {
  $s = Get-MediaSession $target
  if (-not $s) { return $false }
  $op = switch ($cmd) {
    'play_pause' { $s.TryTogglePlayPauseAsync() }
    'play'       { $s.TryPlayAsync() }
    'pause'      { $s.TryPauseAsync() }
    'next'       { $s.TrySkipNextAsync() }
    'previous'   { $s.TrySkipPreviousAsync() }
    default      { throw "unknown media command $cmd" }
  }
  [bool](Wait-WinRt $op ([bool]))
}

function Get-DeckState($target) {
  $mi = $null
  try { $mi = Get-MediaInfo $target } catch { }
  @{
    volume    = [int][Math]::Round([DeckAudio.Endpoint]::GetVolume(0) * 100)
    muted     = [DeckAudio.Endpoint]::GetMute(0)
    mic       = [DeckAudio.Endpoint]::HasDevice(1)
    mic_muted = [DeckAudio.Endpoint]::GetMute(1)
    media     = $mi
  }
}

# ---------------------------------------------------------------- Discord
# Discord has no global shortcut for screen share, and its mute/deafen shortcuts only work while
# its window is focused. Instead we press Discord's own buttons through Windows UI Automation
# (the accessibility interface screen readers use). This works while you're in a game.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Language CSharp @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class DeckWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  // Top-level windows (visible or hidden in the tray) of the given processes with a title.
  public static IntPtr[] Find(int[] pids, string cls) {
    var set = new HashSet<int>(pids); var found = new List<IntPtr>();
    EnumWindows((h, l) => {
      int pid; GetWindowThreadProcessId(h, out pid);
      if (!set.Contains(pid)) return true;
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      if (c.ToString() == cls && t.Length > 0) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
"@
$UIA = [System.Windows.Automation.AutomationElement]
$script:discordWin = $null
$script:discordBtns = @{}

function Get-DiscordWindow {
  if ($script:discordWin) {
    try { $null = $script:discordWin.Current.Name; return $script:discordWin } catch { $script:discordWin = $null }
  }
  $pids = @(Get-Process Discord -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  if (-not $pids) { return $null }
  foreach ($h in [DeckWin]::Find([int[]]$pids, 'Chrome_WidgetWin_1')) {
    try { $e = $UIA::FromHandle($h) } catch { continue }
    if ($e.Current.Name -match 'Discord') { $script:discordWin = $e; $script:discordBtns = @{}; return $e }
  }
  $null
}

# Find a Discord button by its exact name (e.g. "Mute", "Deafen"); cached until Discord redraws it.
function Get-DiscordButton($name) {
  $b = $script:discordBtns[$name]
  if ($b) { try { if ($b.Current.Name -eq $name) { return $b } } catch { } }
  $win = Get-DiscordWindow
  if (-not $win) { return $null }
  $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::NameProperty, $name)
  for ($i = 0; $i -lt 4; $i++) {   # Discord switches on its accessibility tree the first time it's asked
    $b = $win.FindFirst('Descendants', $cond)
    if ($b) { $script:discordBtns[$name] = $b; return $b }
    Start-Sleep -Milliseconds 250
  }
  $null
}

function Get-DiscordToggle($name) {
  $b = Get-DiscordButton $name
  if (-not $b) { return $null }
  try { return ($b.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq 'On') } catch { return $null }
}

function Invoke-DiscordToggle($name) {
  if (-not (Get-Process Discord -ErrorAction SilentlyContinue)) { throw "Discord isn't running" }
  $b = Get-DiscordButton $name
  if (-not $b) { throw "Couldn't find Discord's $name button" }
  $b.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
}

function Find-DiscordByName($win, $name, $waitMs) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::NameProperty, $name)
  $until = [DateTime]::Now.AddMilliseconds($waitMs)
  do {
    $e = $win.FindFirst('Descendants', $cond)
    if ($e) { return $e }
    Start-Sleep -Milliseconds 150
  } while ([DateTime]::Now -lt $until)
  $null
}

# Start sharing a whole screen ("Screen 1" = Discord's name for the main monitor here), or stop if already streaming.
function Invoke-DiscordScreenshare($screen) {
  if (-not (Get-Process Discord -ErrorAction SilentlyContinue)) { throw "Discord isn't running" }
  $win = Get-DiscordWindow
  if (-not $win) { throw "Couldn't find Discord's window" }
  $stop = Find-DiscordByName $win 'Stop Streaming' 0
  if ($stop) { $stop.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return 'stopped' }
  if (-not (Find-DiscordByName $win 'Disconnect' 300)) { throw "Join a voice channel first" }
  # The call buttons under the voice panel are, left to right: Camera, Share Your Screen, Activity, Soundboard.
  $btnCond = New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $btns = @($win.FindAll('Descendants', $btnCond))
  $sb = $btns | Where-Object { $_.Current.Name -match 'Soundboard' } | Select-Object -First 1
  if (-not $sb) { throw "Couldn't find Discord's call buttons" }
  $y = $sb.Current.BoundingRectangle.Y
  $row = @($btns | Where-Object { [Math]::Abs($_.Current.BoundingRectangle.Y - $y) -lt 4 } | Sort-Object { $_.Current.BoundingRectangle.X })
  if ($row.Count -lt 4) { throw "Couldn't find Discord's Share Your Screen button" }
  $share = $row[1]
  try { $share.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle() }
  catch { $share.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  $tab = Find-DiscordByName $win 'Entire Screen' 4000
  if (-not $tab) { throw "Discord's screen picker didn't open" }
  $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
  if (-not $screen) { $screen = 'Screen 1' }
  $pick = Find-DiscordByName $win $screen 3000
  if (-not $pick) { throw "Discord didn't list '$screen'" }
  $pick.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()   # this goes live straight away
  $golive = Find-DiscordByName $win 'Go Live' 800   # older Discord versions ask to confirm
  if ($golive) { $golive.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  'started'
}

function Get-DiscordState {
  if (-not (Get-Process Discord -ErrorAction SilentlyContinue)) { return @{ running = $false } }
  @{ running = $true; muted = (Get-DiscordToggle 'Mute'); deafened = (Get-DiscordToggle 'Deafen')
     in_voice = [bool](Get-DiscordButton 'Disconnect')
     streaming = [bool](Find-DiscordByName (Get-DiscordWindow) 'Stop Streaming' 0) }
}

[Console]::Out.WriteLine('{"ready":true,"media":' + ([bool]$media).ToString().ToLower() + '}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $res = @{ ok = $true }
    switch ($req.cmd) {
      'state'           { $res.state = Get-DeckState $req.target }
      'toggle_mute'     { [DeckAudio.Endpoint]::SetMute(0, -not [DeckAudio.Endpoint]::GetMute(0)) }
      'set_mute'        { [DeckAudio.Endpoint]::SetMute(0, [bool]$req.value) }
      'toggle_mic_mute' { [DeckAudio.Endpoint]::SetMute(1, -not [DeckAudio.Endpoint]::GetMute(1)) }
      'set_mic_mute'    { [DeckAudio.Endpoint]::SetMute(1, [bool]$req.value) }
      'set_volume'      { [DeckAudio.Endpoint]::SetVolume(0, [float]$req.value / 100) }
      'change_volume'   { [DeckAudio.Endpoint]::SetVolume(0, [DeckAudio.Endpoint]::GetVolume(0) + [float]$req.value / 100) }
      'media'           { $res.handled = Invoke-Media $req.value $req.target }
      'devices'         {
        $conv = { param($d) @{ id = $d.id; name = $d.name; desc = $d.desc; iface = $d.iface; default = $d.isDefault; comms = $d.isComms } }
        $res.outputs = @([DeckAudio.Devices]::List(0) | ForEach-Object { & $conv $_ })
        $res.inputs  = @([DeckAudio.Devices]::List(1) | ForEach-Object { & $conv $_ })
      }
      'set_default'     { [DeckAudio.Devices]::SetDefault([string]$req.value) }
      'discord_state'   { $res.discord = Get-DiscordState }
      'discord_toggle'  { Invoke-DiscordToggle ([string]$req.value) }
      'discord_screenshare' { $res.result = Invoke-DiscordScreenshare ([string]$req.value) }
      default           { throw "unknown command $($req.cmd)" }
    }
  } catch {
    $res = @{ ok = $false; error = "$($_.Exception.Message)" }
  }
  [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}
