# Tablet Deck

This turns an Android tablet into a Stream Deck–style button panel for this Windows PC. It
works over a USB cable, or over Wi-Fi if you prefer.

**New here? Read [instructions.txt](instructions.txt)** for the step-by-step setup: double-click
`install.bat`, then use the **Tablet Deck** settings app (Start menu) to change your buttons
with a mouse. The sections below are reference detail.

## One-time setup (USB)

1. **Install adb on the PC** (Google's Android platform tools). Use either of these:
   - `winget install Google.PlatformTools`, or
   - Download "SDK Platform-Tools for Windows" from developer.android.com and unzip it so that
     `platform-tools\adb.exe` sits inside this folder.
2. **Turn on USB debugging on the tablet.** Open Settings → About tablet and tap **Build number**
   7 times. Then go to Settings → System → Developer options and turn on **USB debugging**.
3. Plug the tablet in. When the tablet asks **"Allow USB debugging?"**, tick *Always allow* and tap **Allow**.

## Starting automatically

`setup-autostart.ps1` puts a **Tablet Deck** shortcut in your Windows Startup folder, so the server
starts hidden every time you log in. Its output goes to `deck.log` instead of a window. It uses
about 160 MB of RAM and roughly 0.03% CPU.

- **Stop it:** run `stop.bat`
- **Start it again:** run the "Tablet Deck" shortcut in the Startup folder, or `start.bat` to watch its output
- **Turn off auto-start:** Task Manager → Startup apps → Tablet Deck → Disable. To remove it
  completely, run `powershell -ExecutionPolicy Bypass -File setup-autostart.ps1 -Remove`.

## Every time

Double-click **`start.bat`**. When the tablet is plugged in, the server sets up the USB link
and opens `http://localhost:8765` in the tablet's browser. If you replug the cable, the link
comes back by itself.

### The Tablet Deck app

The tablet has a real Android app, **Tablet Deck**, which you'll find in its app drawer. It runs
full screen in landscape with no browser, and keeps the screen on while it's open. When you plug
in the tablet with `start.bat` running, the app opens by itself. If the PC isn't reachable, the
app shows "Waiting for PC…" and reconnects on its own. The tablet's Back button goes to the
previous deck page, and on the first page it leaves the app.

The app is only a frame around the page the PC serves. To change buttons, edit `config.json`,
and to change the look, edit `static/`. Neither needs a rebuild.

To rebuild or reinstall the app, for example after a factory reset, plug in the tablet and run:

```powershell
powershell -ExecutionPolicy Bypass -File android\build.ps1 -Install
```

This uses the tools in `android-sdk\` (portable JDK 17, build-tools 34, Android 34 platform) and
needs no Android Studio. The app's source is in `android\src`.

The tablet's built-in WebView is version 70 (from 2018), so the page avoids newer CSS and
JavaScript features. Updating **Android System WebView** from the Play Store makes it faster, but
isn't required.

If you'd rather use Chrome, open `http://localhost:8765` there instead.

## Wi-Fi instead

Run `start.bat --lan`. The console prints a link with a token in it. Open that link on the
tablet. The token stops other devices on your network from pressing your buttons.

## Editing buttons

**On the tablet:** tap **✎** in the top-right corner. Then:
- Tap any button, or an empty **+** slot, to edit it. **Start from a preset** fills in everything
  for common buttons. **Try it** runs the button without saving it. **Move**, then tapping another
  slot, swaps the two buttons.
- Use the page picker, **Page settings** (name and grid size, or delete the page) and **+ Page**
  at the top.
- Tap **Done** when you're finished.

Every save keeps the previous version in `backups\`, up to the last 30.

**On the PC:** edit `config.json`. The tablet picks up the changes within about 3 seconds. Each
page is a grid of `cols` × `rows` buttons, filled left to right. Use `{}` for an empty slot.

```json
{ "label": "Discord Mic", "icon": "🎙", "color": "#3b2a6b",
  "action": { "type": "hotkey", "keys": "ctrl+shift+m" } }
```

| `type` | Fields | Does |
|---|---|---|
| `hotkey` | `keys`: `"ctrl+shift+m"`, `"win+d"`, `"f13"`, `"media_play_pause"`, `"volume_up"` … | Presses the key combination |
| `text` | `text` (`\n` = Enter) | Types the text |
| `launch` | `target`, optional `args` [], `cwd` | Opens an app, file, or folder |
| `url` | `url` | Opens it in the PC's browser |
| `powershell` | `command`, optional `show: true` | Runs a PowerShell command (hidden window) |
| `multi` | `steps` [actions], `delay_ms` | Runs several actions in order |
| `page` | `page` (a page `id`) | Opens another page on the tablet |
| `back` | — | Goes back to the previous page |
| `media` | `command`: `play_pause`, `next`, `previous`, `play`, `pause` | Controls whatever is playing (Spotify, browser, …) |
| `audio` | `command`: `toggle_mic_mute`, `toggle_mute`, `volume_up`/`volume_down` (+`step`), `set_volume` (+`value`), `mic_mute`, `mic_unmute` | Windows sound and mic, for all apps |
| `obs` | `request` (an OBS WebSocket request, e.g. `ToggleRecord`), optional `data` | Controls OBS directly |
| `theme` | `command`: `toggle`, `dark`, `light` | Windows dark mode |

### Status lights and live labels

Add these fields to any button:

| Field | Values | Effect |
|---|---|---|
| `state` | `mic_muted`, `pc_muted`, `media_playing`, `dark_mode`, `obs_recording`, `obs_streaming`, `obs_replay`, `obs_scene:<scene name>`, `obs_muted:<source name>` | The button lights up while this is true |
| `on_color`, `on_label`, `on_icon` | | Color, label and icon while lit. The default color is red for muted, recording and streaming, and green for everything else. |
| `display` | `media`, `volume` | Shows the song playing (title and artist), or the volume % |

### Which app the media buttons control

Hold **Play / Pause**, **Previous** or **Next** for half a second to choose:
- **All apps:** whatever Windows says is playing, including YouTube and other videos
- **Spotify only:** always Spotify, even while a video plays in the browser

The choice is saved as `"media_target"` in `config.json`. While it's set to Spotify, those buttons
show a green **Spotify** tag. If Spotify isn't open, they show an error instead of controlling
something else. Media buttons fire when you lift your finger rather than when you touch, so a
hold doesn't also play or pause.

### Discord

Action `{"type": "discord", "command": "mute" | "deafen" | "screenshare"}` presses Discord's own
buttons through Windows UI Automation, the accessibility interface screen readers use. It works
while a game is focused, and you don't need to set any keybinds in Discord.
- **Screenshare** shares the whole screen named by `"screen"` (default `"Screen 1"`, your main
  monitor). Press it again while you're streaming to stop. You need to be in a voice channel.
- **Lights:** `discord_muted`, `discord_deafened`, `discord_streaming`, `discord_in_voice`
- A Discord update that changes its layout could break screenshare. The deck then shows an error
  such as "Couldn't find Discord's Share Your Screen button".

### Lyrics page

A page with `"dynamic": "lyrics"` shows the song Spotify is playing, line by line. The line being
sung is highlighted, and the page scrolls along with the song. Spotify doesn't share its lyrics
with other programs, so the deck gets them from LRCLIB (lrclib.net), a free public lyrics
database. Only the song's title, artist, album and length are sent. Some songs aren't in it,
especially remixes and Nightcore versions, and the page says so. A few songs only have lyrics
without timings; those are shown without highlighting.

The Previous, Play/Pause and Next buttons under the lyrics always control Spotify, whatever the
main media buttons are set to. A media action can name its app the same way: `"target": "spotify"`.

### Audio devices page

A page with `"dynamic": "audio_devices"` fills itself with your PC's sound outputs, then your
inputs. The ones in use light up green, and tapping one makes it the Windows default for
everything: apps, games and calls. Devices you plug in appear by themselves. Devices whose name
contains anything in `"hide_audio_devices"` in `config.json` are left out. The default hides
`["Steam Streaming"]`.

Apps that you've set to a specific device, instead of "Default", keep using that device. In
Discord, set **Settings → Voice & Video → Input/Output device** to **Default** if you want it to
follow the deck.

### OBS

The deck reads OBS's own WebSocket settings, so you don't need to copy a password. You do need
to switch the WebSocket server on once: in OBS, go to **Tools → WebSocket Server Settings →
Enable WebSocket server**. After that, the OBS buttons work and light up while OBS is open.

### Discord

Discord only lets apps it has approved control voice. Instead, the deck's **Mic** button mutes
your microphone in Windows itself, so it works in Discord, games and every other app, and it
lights up while muted. Discord's own mute and deafen use its default keybinds (Ctrl+Shift+M and
Ctrl+Shift+D).

**OBS tip:** F13–F24 exist in Windows, but no keyboard has them. Bind them in OBS under
Settings → Hotkeys, using the deck to press each key while the field is focused. That way they
never clash with anything else, and they work while OBS is in the background.

## Security

By default the server only listens on `127.0.0.1`. Only this PC, and the tablet through the
USB link, can reach it. `powershell` buttons run commands, so only use `--lan` on a network
you trust.
