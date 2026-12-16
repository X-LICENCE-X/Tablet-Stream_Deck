"use strict";
// Tablet Deck front end: button grid, live status lights, and an on-tablet button editor.
// Kept to features Chrome/WebView 70+ supports.

const $ = id => document.getElementById(id);
const grid = $("grid"), titleEl = $("title"), backBtn = $("back"), statusEl = $("status");
const toastEl = $("toast"), offlineEl = $("offline"), sheet = $("sheet"), sheetBody = $("sheet-body");
const editBtn = $("edit"), editTools = $("edit-tools"), pagePick = $("page-pick");

// LAN mode token (?t=...) is remembered so the home-screen shortcut keeps working.
const urlToken = new URLSearchParams(location.search).get("t");
if (urlToken) localStorage.setItem("deckToken", urlToken);
const token = localStorage.getItem("deckToken") || "";
const authHeaders = token ? { "X-Deck-Token": token } : {};
const withToken = path => path + (token ? (path.indexOf("?") < 0 ? "?" : "&") + "t=" + encodeURIComponent(token) : "");

let config = null, configText = "", pageId = null;
const navStack = [];
let live = { states: {} };   // latest /api/state
let editMode = false, moveFrom = null;
let shownButtons = [];        // what's on screen now (a page's buttons, or generated ones)
let devices = null, devicesText = "";

// ------------------------------------------------------------------ helpers

function setStatus(ok) {
  statusEl.className = "dot " + (ok ? "ok" : "bad");
  offlineEl.hidden = ok;
}

let toastTimer;
function toast(msg, good) {
  toastEl.textContent = msg;
  toastEl.className = good ? "good" : "";
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 3000);
}

async function api(path, body) {
  const opts = { headers: Object.assign({}, authHeaders), cache: "no-store" };
  if (body !== undefined) {
    opts.method = "POST";
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(withToken(path), opts);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* not json */ }
  if (!res.ok) throw new Error((data && data.error) || "HTTP " + res.status);
  return { data, text };
}

function el(tag, props, children) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    if (k === "class") e.className = props[k];
    else if (k === "style") e.setAttribute("style", props[k]);
    else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), props[k]);
    else if (k in e) e[k] = props[k];
    else e.setAttribute(k, props[k]);
  }
  (children || []).forEach(c => c != null && e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
  return e;
}

const clone = o => JSON.parse(JSON.stringify(o));
const currentPage = () => config.pages.find(p => p.id === pageId);
const gridSize = page => ({ cols: page.cols || config.cols || 5, rows: page.rows || config.rows || 3 });

// ------------------------------------------------------------------ config + state polling

async function loadConfig(force) {
  try {
    const { text } = await api("/api/config");
    setStatus(true);
    if (text === configText && !force) return;
    if (!sheet.hidden && !force) return; // don't yank the form while editing
    configText = text;
    config = JSON.parse(text);
    if (!pageId || !config.pages.some(p => p.id === pageId)) pageId = config.pages[0].id;
    render();
  } catch (e) {
    setStatus(false);
  }
}

async function loadState() {
  if (!config || document.visibilityState !== "visible") return;
  try {
    live = (await api("/api/state")).data || { states: {} };
    applyLive();
  } catch (_) { /* connection shown by config poll */ }
}

// ------------------------------------------------------------------ rendering

const RED_STATES = /muted|recording|streaming/;
function litColor(b) {
  if (b.on_color) return b.on_color;
  return RED_STATES.test(b.state || "") ? "#b91c1c" : "#15803d";
}

// ---------- self-filling "Audio devices" page (page.dynamic === "audio_devices")

const isDevicePage = page => page && page.dynamic === "audio_devices";
const GENERIC_DESC = /^(speakers?|headphones?|headset.*|earphones?|microphone.*|mic|line.*|digital.*|realtek.*)$/i;

function deviceButtons() {
  if (!devices) return [{ label: "Loading…", icon: "⏳" }];
  const make = (d, isOutput) => {
    const generic = GENERIC_DESC.test(d.desc || "");
    const icon = !isOutput ? "🎙" : /head|ear/i.test(d.desc) ? "🎧" : /speaker/i.test(d.desc) ? "🔊" : "🖥";
    return {
      label: (generic ? d.iface : d.desc) || d.name,
      sub: (isOutput ? "Output · " : "Input · ") + ((generic ? d.desc : d.iface) || ""),
      icon, color: isOutput ? "#1e3a5f" : "#3b2a6b", on_color: "#15803d",
      _on: !!d.default, _device: true, action: { type: "audio_device", id: d.id },
    };
  };
  const outs = devices.outputs.map(d => make(d, true));
  const ins = devices.inputs.map(d => make(d, false));
  const cols = gridSize(currentPage()).cols;
  while (outs.length % cols) outs.push({});  // inputs start on their own row
  return outs.concat(ins);
}

async function loadDevices() {
  try {
    const { data, text } = await api("/api/devices");
    if (text === devicesText) return;
    devicesText = text;
    devices = data;
    if (isDevicePage(currentPage()) && sheet.hidden) render();
  } catch (e) {
    if (isDevicePage(currentPage())) toast("Couldn't list sound devices: " + e.message);
  }
}

// ---------- lyrics page (page.dynamic === "lyrics"): Spotify's current song, line by line

const lyricsEl = $("lyrics"), lyLines = $("ly-lines");
const isLyricsPage = page => page && page.dynamic === "lyrics";
let ly = { key: "", synced: [], at: 0, pos: 0, playing: false, current: -1 };

async function loadLyrics() {
  try {
    const { data } = await api("/api/lyrics");
    const t = data.track;
    $("ly-title").textContent = t ? t.title : "Nothing playing in Spotify";
    $("ly-artist").textContent = t ? t.artist : "";
    if (!t) { ly.key = ""; showLyricsMessage("Play something in Spotify and its lyrics show up here."); return; }
    ly.pos = t.position || 0; ly.at = Date.now(); ly.playing = !!t.playing;
    showPlaying();
    const key = t.artist + "\n" + t.title;
    if (key === ly.key) return;
    ly.key = key; ly.current = -1;
    const L = data.lyrics || {};
    ly.synced = L.synced || [];
    lyLines.textContent = "";
    lyLines.scrollTop = 0;
    if (L.error) return showLyricsMessage(L.error);
    if (L.instrumental) return showLyricsMessage("♪ Instrumental ♪");
    if (ly.synced.length) {
      ly.synced.forEach(([, words]) => lyLines.appendChild(el("p", { class: "ly-line" }, [words || "♪"])));
    } else if (L.plain) {
      L.plain.split("\n").forEach(words => lyLines.appendChild(el("p", { class: "ly-line plain" }, [words || " "])));
    } else {
      showLyricsMessage("No lyrics found for this song.");
    }
  } catch (e) {
    showLyricsMessage(e.message === "Failed to fetch" ? "Couldn't reach the PC" : e.message);
  }
}
// Previous / Play-Pause / Next under the lyrics: always Spotify, whatever the main media buttons do.
const lyPlay = $("ly-play");
function showPlaying() { const t = ly.playing ? "⏸" : "▶"; if (lyPlay.textContent !== t) lyPlay.textContent = t; }
$("ly-controls").addEventListener("pointerdown", async e => {
  const btn = e.target.closest(".ly-btn");
  if (!btn) return;
  if (navigator.vibrate) navigator.vibrate(12);
  btn.classList.add("down");
  setTimeout(() => btn.classList.remove("down"), 150);
  const cmd = btn.dataset.cmd;
  if (cmd === "play_pause") {   // flip straight away so the lyrics pause/resume without waiting
    ly.pos += ly.playing ? (Date.now() - ly.at) / 1000 : 0; ly.at = Date.now();
    ly.playing = !ly.playing; showPlaying();
  }
  try {
    await api("/api/run", { action: { type: "media", command: cmd, target: "spotify" } });
    setTimeout(loadLyrics, cmd === "play_pause" ? 400 : 700);
  } catch (err) {
    toast(err.message === "Failed to fetch" ? "Couldn't reach the PC" : err.message);
    loadLyrics();
  }
});

function showLyricsMessage(msg) {
  ly.synced = []; lyLines.textContent = "";
  lyLines.appendChild(el("p", { class: "ly-msg" }, [msg]));
}
// Highlight the line being sung, using the song position the PC last reported plus the time since.
function tickLyrics() {
  if (!isLyricsPage(currentPage()) || !ly.synced.length) return;
  const pos = ly.pos + (ly.playing ? (Date.now() - ly.at) / 1000 : 0) + 0.25;
  let i = -1;
  while (i + 1 < ly.synced.length && ly.synced[i + 1][0] <= pos) i++;
  if (i === ly.current) return;
  const lines = lyLines.children;
  if (lines[ly.current]) lines[ly.current].classList.remove("now");
  ly.current = i;
  if (lines[i]) {
    lines[i].classList.add("now");
    const target = lines[i].offsetTop - lyLines.clientHeight * 0.4;
    lyLines.scrollTo ? lyLines.scrollTo({ top: target, behavior: "smooth" }) : (lyLines.scrollTop = target);
  }
}
setInterval(tickLyrics, 200);
setInterval(() => { if (config && isLyricsPage(currentPage()) && document.visibilityState === "visible") loadLyrics(); }, 1500);

function render() {
  const page = currentPage();
  const lyricsView = isLyricsPage(page) && !editMode;
  lyricsEl.hidden = !lyricsView;
  grid.hidden = lyricsView;
  let { cols, rows } = gridSize(page);
  let buttons = page.buttons;
  if (isDevicePage(page)) {
    // Devices first, then Back in the last slot; grow the grid if there are lots of devices.
    const list = deviceButtons();
    rows = Math.max(rows, Math.ceil((list.length + 1) / cols));
    buttons = list.slice();
    while (buttons.length < cols * rows - 1) buttons.push({});
    buttons.push({ label: "Back", icon: "↩", color: "#14432a", action: { type: "back" } });
  }
  shownButtons = buttons;
  grid.style.setProperty("--cols", cols);
  grid.style.setProperty("--rows", rows);
  document.body.classList.toggle("editing", editMode);
  titleEl.textContent = editMode ? "Editing" : (page.name || page.id);
  backBtn.hidden = editMode || navStack.length === 0;
  editBtn.hidden = editMode;
  editTools.hidden = !editMode;
  if (editMode) fillPagePick();

  const frag = document.createDocumentFragment();
  for (let i = 0; i < cols * rows; i++) {
    const b = buttons[i];
    const isEmpty = !b || (!b.label && !b.icon && !b.display);
    const key = el("button", { class: "key" + (isEmpty ? " empty" : "") });
    key.dataset.index = i;
    if (isEmpty) {
      if (editMode) key.appendChild(el("span", { class: "icon plus" }, ["+"]));
      else key.disabled = true;
    } else {
      if (b.color) key.style.setProperty("--bg", b.color);
      if (b.text_color) key.style.setProperty("--fg", b.text_color);
      if (b.action && b.action.type === "page") key.classList.add("page");
      key.appendChild(el("span", { class: "icon" }, [b.icon || ""]));
      key.appendChild(el("span", { class: "label" }, [b.label || ""]));
      key.appendChild(el("span", { class: "sub" }));
      if (b.state || b._device) key.appendChild(el("span", { class: "lamp" }));
      if (b.action && b.action.type === "media") key.appendChild(el("span", { class: "tag" }));
    }
    if (editMode && moveFrom === i) key.classList.add("moving");
    frag.appendChild(key);
  }
  grid.textContent = "";
  grid.appendChild(frag);
  applyLive();
}

// Light up / relabel buttons from the latest state without rebuilding the grid.
function applyLive() {
  if (!config) return;
  const states = live.states || {};
  const keys = grid.children;
  for (let i = 0; i < keys.length; i++) {
    const b = shownButtons[i];
    const key = keys[i];
    if (!b || key.classList.contains("empty")) continue;
    let on = b._device ? b._on : !!(b.state && states[b.state]);
    const icon = key.querySelector(".icon"), label = key.querySelector(".label"), sub = key.querySelector(".sub");
    let labelText = b.label || "", subText = b.sub || "";
    if (b.display === "media") {
      const m = live.media;
      if (m && m.title) { labelText = m.title; subText = m.artist || m.app || ""; }
      else subText = "Nothing playing";
      if (!b.state) on = !!(m && m.playing);
    } else if (b.display === "volume" && live.volume != null) {
      subText = live.volume + "%";
    }
    if (on && b.on_label) labelText = b.on_label;
    const iconText = (on && b.on_icon) || b.icon || "";
    key.classList.toggle("on", on);
    key.style.setProperty("--lit", litColor(b));
    if (icon.textContent !== iconText) icon.textContent = iconText;
    if (label.textContent !== labelText) label.textContent = labelText;
    if (sub.textContent !== subText) sub.textContent = subText;
    const tag = key.querySelector(".tag");
    if (tag) {
      const t = live.media_target && live.media_target !== "all" ? live.media_target.charAt(0).toUpperCase() + live.media_target.slice(1) : "";
      if (tag.textContent !== t) tag.textContent = t;
    }
  }
}

function goTo(id) {
  if (!config.pages.some(p => p.id === id)) return toast("There's no page called " + id);
  navStack.push(pageId);
  pageId = id;
  render();
  if (isDevicePage(currentPage())) loadDevices();
  if (isLyricsPage(currentPage())) { ly.key = ""; loadLyrics(); }
}

function goBack() {
  if (!navStack.length) return;
  pageId = navStack.pop();
  render();
}

function flash(key, cls) {
  key.classList.remove("ok", "err");
  key.classList.add(cls);
  setTimeout(() => key.classList.remove(cls), cls === "ok" ? 180 : 900);
}

async function press(key) {
  const index = Number(key.dataset.index);
  const b = shownButtons[index];
  const action = (b && b.action) || {};
  if (navigator.vibrate) navigator.vibrate(12);
  if (action.type === "page") return goTo(action.page);
  if (action.type === "back") return goBack();
  try {
    if (b._device) {
      // Light the tapped device straight away, then confirm with a fresh list from the PC.
      shownButtons.forEach(x => { if (x._device && /^Output/.test(x.sub) === /^Output/.test(b.sub)) x._on = (x === b); });
      applyLive();
      await api("/api/run", { action });
      setTimeout(loadDevices, 150);
    } else {
      await api("/api/press", { page: pageId, index });
    }
    setStatus(true);
    flash(key, "ok");
    setTimeout(loadState, 120);
  } catch (e) {
    flash(key, "err");
    toast(e.message === "Failed to fetch" ? "Couldn't reach the PC" : e.message);
  }
}

// Normal mode fires on pointerdown (no tap delay). Edit mode uses click so mis-taps are harmless.
// Media buttons (Play/Pause, Previous, Next) also have a hold: press and hold to choose which
// app they control. Those fire on release instead, so a hold doesn't also play/pause.
const HOLD_MS = 450;
let hold = null;   // { key, timer }
const isMediaKey = key => { const b = shownButtons[Number(key.dataset.index)]; return !!(b && b.action && b.action.type === "media"); };

grid.addEventListener("pointerdown", e => {
  if (editMode) return;
  const key = e.target.closest(".key");
  if (!key || key.disabled) return;
  key.classList.add("down");
  if (!isMediaKey(key)) return press(key);
  cancelHold();
  hold = { key, timer: setTimeout(() => {
    hold = null;
    key.classList.remove("down");
    if (navigator.vibrate) navigator.vibrate(30);
    openMediaMenu();
  }, HOLD_MS) };
});
function cancelHold() { if (hold) { clearTimeout(hold.timer); hold = null; } }
grid.addEventListener("pointerup", () => {
  if (!hold) return;
  const key = hold.key;
  cancelHold();
  press(key);   // released before the hold time: a normal tap
});

const MEDIA_TARGETS = [
  ["all", "🌐", "All apps", "Whatever is playing: Spotify, YouTube, videos…"],
  ["spotify", "🎵", "Spotify only", "Only ever controls Spotify, even while a video is playing"],
];
function openMediaMenu() {
  const current = live.media_target || "all";
  sheetBody.textContent = "";
  sheetBody.appendChild(el("div", { class: "sheet-head" }, [
    el("p", { class: "sheet-title" }, ["Media buttons control…"]),
    el("button", { class: "bar-btn text", textContent: "Cancel", onclick: closeSheet })]));
  MEDIA_TARGETS.forEach(([id, icon, name, hint]) => {
    sheetBody.appendChild(el("button", {
      class: "choice" + (id === current ? " chosen" : ""),
      onclick: async () => {
        closeSheet();
        try {
          await api("/api/media_target", { target: id });
          live.media_target = id;
          applyLive();
          toast("Media buttons: " + name, true);
          setTimeout(loadState, 150);
        } catch (e) { toast(e.message); }
      },
    }, [el("span", { class: "choice-icon" }, [icon]),
        el("span", { class: "choice-text" }, [el("b", {}, [name]), el("small", {}, [hint])]),
        el("span", { class: "choice-check" }, [id === current ? "✓" : ""])]));
  });
  sheetBody.appendChild(el("p", { class: "hint" }, ["Applies to Play / Pause, Previous and Next. Hold any of them to change it again."]));
  sheet.hidden = false;
}
grid.addEventListener("click", e => {
  if (!editMode) return;
  const key = e.target.closest(".key");
  if (!key) return;
  const i = Number(key.dataset.index);
  if (isLyricsPage(currentPage())) return toast("This page shows Spotify's lyrics, so there's nothing to edit here.", true);
  if (isDevicePage(currentPage())) return toast("This page fills itself with your sound devices, so there's nothing to edit here.", true);
  if (moveFrom !== null) return finishMove(i);
  openButtonEditor(i);
});
const release = () => grid.querySelectorAll(".key.down").forEach(k => k.classList.remove("down"));
grid.addEventListener("pointerup", release);
grid.addEventListener("pointercancel", () => { cancelHold(); release(); });
grid.addEventListener("pointerleave", () => { cancelHold(); release(); });
grid.addEventListener("contextmenu", e => e.preventDefault());
backBtn.addEventListener("pointerdown", goBack);

// ------------------------------------------------------------------ edit mode

editBtn.addEventListener("click", () => { editMode = true; moveFrom = null; navStack.length = 0; render(); });
$("edit-done").addEventListener("click", () => { editMode = false; moveFrom = null; closeSheet(); render(); });
pagePick.addEventListener("change", () => { pageId = pagePick.value; moveFrom = null; render(); });
$("page-settings").addEventListener("click", openPageSettings);
$("add-page").addEventListener("click", addPage);

function fillPagePick() {
  pagePick.textContent = "";
  config.pages.forEach(p => pagePick.appendChild(el("option", { value: p.id, textContent: p.name || p.id })));
  pagePick.value = pageId;
}

async function saveConfig(newConfig, message) {
  try {
    await api("/api/config", newConfig);
    config = newConfig;
    configText = "";
    closeSheet();
    await loadConfig(true);
    if (message) toast(message, true);
    return true;
  } catch (e) {
    toast("Couldn't save: " + e.message);
    return false;
  }
}

function finishMove(target) {
  const from = moveFrom;
  moveFrom = null;
  if (from === target) return render();
  const c = clone(config);
  const btns = c.pages.find(p => p.id === pageId).buttons;
  const n = Math.max(from, target) + 1;
  while (btns.length < n) btns.push({});
  const t = btns[from]; btns[from] = btns[target]; btns[target] = t;
  saveConfig(c, "Moved");
}

function closeSheet() { sheet.hidden = true; sheetBody.textContent = ""; }
sheet.addEventListener("click", e => { if (e.target === sheet) closeSheet(); });

// ---------- option lists

const SWATCHES = ["", "#1e3a5f", "#2a2f3a", "#4a1d1d", "#5c1a1a", "#3b2a6b", "#14432a", "#3d3520", "#0f4c5c", "#5b2148", "#7c2d12", "#374151"];
const EMOJI = ["⏯", "⏮", "⏭", "🔊", "🔉", "🔇", "🎙", "🎧", "🎵", "🎬", "🎥", "⏺", "📡", "💾", "🖥", "📁", "🌐", "💬",
  "🎮", "🕹", "⚙️", "🔒", "🌓", "✂️", "📋", "🔍", "⭐", "🔥", "☕", "👋", "✅", "❌", "↩", "➕", "📸", "🚀"];

const ACTION_TYPES = [
  ["", "Nothing"], ["hotkey", "Press keys"], ["media", "Media control (Spotify etc.)"], ["audio", "Volume / mute / mic"],
  ["discord", "Discord: mute, deafen, screenshare"],
  ["launch", "Open an app, file or folder"], ["url", "Open a website"], ["text", "Type text"],
  ["theme", "Dark / light mode"], ["powershell", "Run a PowerShell command"], ["page", "Go to another page"],
  ["back", "Go back a page"], ["multi", "Several steps (edit in config.json)"],
];
const MEDIA_CMDS = [["play_pause", "Play / pause"], ["next", "Next track"], ["previous", "Previous track"], ["play", "Play"], ["pause", "Pause"]];
const AUDIO_CMDS = [["toggle_mic_mute", "Mic mute on/off"], ["toggle_mute", "PC sound mute on/off"], ["volume_up", "Volume up"],
  ["volume_down", "Volume down"], ["set_volume", "Set volume to…"], ["mic_mute", "Mic mute"], ["mic_unmute", "Mic unmute"]];
const OBS_REQUESTS = [["ToggleRecord", "Start / stop recording"], ["ToggleRecordPause", "Pause / resume recording"],
  ["ToggleStream", "Start / stop streaming"], ["SetCurrentProgramScene", "Switch to scene…"],
  ["ToggleInputMute", "Mute / unmute a source…"], ["SaveReplayBuffer", "Save replay"],
  ["ToggleReplayBuffer", "Replay buffer on/off"], ["ToggleVirtualCam", "Virtual camera on/off"]];
const THEME_CMDS = [["toggle", "Toggle"], ["dark", "Dark"], ["light", "Light"]];

function stateOptions(info) {
  const opts = [["", "Never"], ["mic_muted", "Mic is muted"], ["pc_muted", "PC sound is muted"],
    ["media_playing", "Music is playing"], ["dark_mode", "Dark mode is on"], ["discord_muted", "Discord: muted"],
    ["discord_deafened", "Discord: deafened"], ["discord_streaming", "Discord: sharing screen"]];
  (info.scenes || []).forEach(s => opts.push(["obs_scene:" + s, "OBS scene is “" + s + "”"]));
  (info.inputs || []).forEach(s => opts.push(["obs_muted:" + s, "OBS source “" + s + "” is muted"]));
  return opts;
}

const PRESETS = [
  ["Media", [
    ["Play / pause", { icon: "⏯", color: "#1e3a5f", action: { type: "media", command: "play_pause" }, state: "media_playing" }],
    ["Now playing (shows song)", { label: "Now playing", icon: "🎵", color: "#1e3a5f", action: { type: "media", command: "play_pause" }, display: "media" }],
    ["Next track", { label: "Next", icon: "⏭", color: "#1e3a5f", action: { type: "media", command: "next" } }],
    ["Previous track", { label: "Prev", icon: "⏮", color: "#1e3a5f", action: { type: "media", command: "previous" } }],
  ]],
  ["Sound and mic", [
    ["Mic mute (all apps, lights up)", { label: "Mic", icon: "🎙", on_label: "Mic muted", on_icon: "🔇", color: "#2a2f3a", action: { type: "audio", command: "toggle_mic_mute" }, state: "mic_muted" }],
    ["Mute PC sound (lights up)", { label: "Mute PC", icon: "🔊", on_label: "PC muted", on_icon: "🔇", color: "#2a2f3a", action: { type: "audio", command: "toggle_mute" }, state: "pc_muted" }],
    ["Volume up (shows level)", { label: "Vol +", icon: "🔊", color: "#2a2f3a", action: { type: "audio", command: "volume_up", step: 5 }, display: "volume" }],
    ["Volume down (shows level)", { label: "Vol −", icon: "🔉", color: "#2a2f3a", action: { type: "audio", command: "volume_down", step: 5 }, display: "volume" }],
  ]],
  ["Discord", [
    ["Discord screenshare (main monitor)", { label: "Screenshare", icon: "🖥", color: "#3b2a6b", action: { type: "discord", command: "screenshare", screen: "Screen 1" }, state: "discord_streaming", on_label: "Stop sharing", on_color: "#b91c1c" }],
    ["Discord mute", { label: "Mute", icon: "🎙", color: "#3b2a6b", action: { type: "discord", command: "mute" }, state: "discord_muted", on_label: "Muted", on_color: "#b91c1c" }],
    ["Discord deafen", { label: "Deafen", icon: "🎧", color: "#3b2a6b", action: { type: "discord", command: "deafen" }, state: "discord_deafened", on_label: "Deafened", on_color: "#b91c1c" }],
  ]],
  ["Windows", [
    ["Dark mode (lights up)", { label: "Dark mode", icon: "🌓", color: "#2a2f3a", action: { type: "theme", command: "toggle" }, state: "dark_mode" }],
    ["Lock PC", { label: "Lock PC", icon: "🔒", color: "#2a2f3a", action: { type: "powershell", command: "rundll32.exe user32.dll,LockWorkStation" } }],
    ["Screenshot", { label: "Screenshot", icon: "✂️", color: "#2a2f3a", action: { type: "hotkey", keys: "win+shift+s" } }],
    ["Show desktop", { label: "Show desktop", icon: "🖥", color: "#2a2f3a", action: { type: "hotkey", keys: "win+d" } }],
    ["Task Manager", { label: "Task Manager", icon: "📊", color: "#2a2f3a", action: { type: "hotkey", keys: "ctrl+shift+esc" } }],
  ]],
  ["Apps", [
    ["Open Spotify", { label: "Spotify", icon: "🎵", color: "#14432a", action: { type: "launch", target: "%APPDATA%\\Spotify\\Spotify.exe" } }],
    ["Open Discord", { label: "Discord", icon: "💬", color: "#3b2a6b", action: { type: "launch", target: "%LOCALAPPDATA%\\Discord\\Update.exe", args: ["--processStart", "Discord.exe"] } }],
    ["Open Steam", { label: "Steam", icon: "🎮", color: "#1e3a5f", action: { type: "launch", target: "C:\\Program Files (x86)\\Steam\\steam.exe" } }],
    ["Open Claude", { label: "Claude", icon: "✳️", color: "#7c2d12", action: { type: "launch", target: "shell:AppsFolder\\Claude_pzs8sxrjxfjjc!Claude" } }],
    ["Open File Explorer", { label: "Files", icon: "📁", color: "#374151", action: { type: "launch", target: "explorer.exe" } }],
  ]],
  ["Pages", [
    ["Go to another page", { label: "Page", icon: "📁", color: "#14432a", action: { type: "page", page: "" } }],
    ["Audio devices folder", { label: "Audio devices", icon: "🎧", color: "#0f4c5c", action: { type: "page", page: "audio" } }],
    ["Back", { label: "Back", icon: "↩", color: "#14432a", action: { type: "back" } }],
  ]],
];

// ---------- form building blocks

function field(labelText, control, hint) {
  return el("label", { class: "field" }, [el("span", { class: "flabel" }, [labelText]), control,
    hint ? el("span", { class: "hint" }, [hint]) : null]);
}
function select(options, value) {
  const s = el("select");
  options.forEach(o => s.appendChild(el("option", { value: o[0], textContent: o[1] })));
  if (value != null && value !== "" && !options.some(o => o[0] === value)) s.appendChild(el("option", { value, textContent: value }));
  s.value = value == null ? "" : value;
  return s;
}
function input(value, placeholder) { return el("input", { type: "text", value: value || "", placeholder: placeholder || "" }); }
function textarea(value, placeholder) { return el("textarea", { value: value || "", placeholder: placeholder || "", rows: 3 }); }

function splitArgs(str) {
  const out = []; const re = /"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(str))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}
const joinArgs = args => (args || []).map(a => /\s/.test(a) ? '"' + a + '"' : a).join(" ");

let obsInfo = { connected: false, scenes: [], inputs: [] };
async function refreshObsInfo() {
  try { obsInfo = (await api("/api/obs")).data; }
  catch (_) { obsInfo = { connected: false, scenes: [], inputs: [], error: "couldn't ask the PC" }; }
  return obsInfo;
}

// ---------- the button editor

async function openButtonEditor(index) {
  const page = currentPage();
  const orig = page.buttons[index] || {};
  let b = clone(orig);
  sheetBody.textContent = "";
  sheetBody.appendChild(el("p", { class: "sheet-title" }, ["Loading…"]));
  sheet.hidden = false;
  if (b.action && b.action.type === "obs") await refreshObsInfo(); // only for old OBS buttons
  draw();

  function draw() {
    sheetBody.textContent = "";
    sheetBody.appendChild(el("div", { class: "sheet-head" }, [
      el("p", { class: "sheet-title" }, [orig.label || orig.icon ? "Edit button" : "New button"]),
      el("button", { class: "bar-btn text", textContent: "Cancel", onclick: closeSheet }),
    ]));

    // Preset
    const preset = el("select");
    preset.appendChild(el("option", { value: "", textContent: "Start from a preset…" }));
    PRESETS.forEach((group, gi) => {
      const og = el("optgroup", { label: group[0] });
      group[1].forEach((p, pi) => og.appendChild(el("option", { value: gi + ":" + pi, textContent: p[0] })));
      preset.appendChild(og);
    });
    preset.addEventListener("change", () => {
      if (!preset.value) return;
      const parts = preset.value.split(":");
      const p = PRESETS[+parts[0]][1][+parts[1]];
      b = clone(p[1]);
      if (!b.label) b.label = p[0].replace(/ \(.*\)$/, "");
      draw();
    });
    sheetBody.appendChild(field("Preset", preset));

    const left = el("div"), right = el("div");
    sheetBody.appendChild(el("div", { class: "cols" }, [left, right]));

    // Look
    const label = input(b.label, "Label");
    label.addEventListener("input", () => (b.label = label.value));
    left.appendChild(field("Label", label));

    const icon = input(b.icon, "Emoji or short text");
    icon.addEventListener("input", () => (b.icon = icon.value));
    const chips = el("div", { class: "chips" });
    EMOJI.forEach(em => chips.appendChild(el("button", { class: "chip", type: "button", textContent: em,
      onclick: () => { b.icon = em; icon.value = em; } })));
    left.appendChild(field("Icon", icon));
    left.appendChild(chips);
    left.appendChild(field("Color", swatchRow(b.color, c => (b.color = c || undefined))));

    // Action
    const act = b.action || {};
    const type = select(ACTION_TYPES, act.type || "");
    const actFields = el("div");
    type.addEventListener("change", () => {
      b.action = type.value ? { type: type.value } : undefined;
      drawAction();
    });
    right.appendChild(field("When pressed", type));
    right.appendChild(actFields);

    // Lights / display (created before drawAction so OBS pickers can update the state choice)
    const stateSel = select(stateOptions(obsInfo), b.state || "");
    stateSel.addEventListener("change", () => { b.state = stateSel.value || undefined; });

    function drawAction() {
      actFields.textContent = "";
      const a = b.action || {};
      const bind = (ctrl, key, conv) => {
        const handler = () => { a[key] = conv ? conv(ctrl.value) : ctrl.value; };
        ctrl.addEventListener("input", handler); ctrl.addEventListener("change", handler);
        return ctrl;
      };
      switch (a.type) {
        case "hotkey":
          actFields.appendChild(field("Keys", bind(input(a.keys, "ctrl+shift+m"), "keys"),
            "Join keys with +. Examples: ctrl+c, win+d, alt+f4, f13, media_play_pause, volume_up"));
          break;
        case "media":
          a.command = a.command || "play_pause";
          actFields.appendChild(field("Control", bind(select(MEDIA_CMDS, a.command), "command")));
          break;
        case "discord":
          a.command = a.command || "mute";
          actFields.appendChild(field("Do", bind(select([["mute", "Mute / unmute"], ["deafen", "Deafen / undeafen"],
            ["screenshare", "Share main screen / stop"]], a.command), "command"), "Discord must be open. Screenshare needs you in a voice channel."));
          break;
        case "audio": {
          a.command = a.command || "toggle_mic_mute";
          const cmd = select(AUDIO_CMDS, a.command);
          const extra = el("div");
          const drawExtra = () => {
            extra.textContent = "";
            if (a.command === "set_volume")
              extra.appendChild(field("Volume %", bind(el("input", { type: "number", min: 0, max: 100, value: a.value != null ? a.value : 50 }), "value", Number)));
            if (a.command === "volume_up" || a.command === "volume_down")
              extra.appendChild(field("Step %", bind(el("input", { type: "number", min: 1, max: 50, value: a.step || 5 }), "step", Number)));
          };
          cmd.addEventListener("change", () => { a.command = cmd.value; drawExtra(); });
          actFields.appendChild(field("Do", cmd));
          actFields.appendChild(extra);
          drawExtra();
          break;
        }
        case "obs": {
          if (!obsInfo.connected) actFields.appendChild(el("p", { class: "warn" },
            ["OBS isn't connected (" + (obsInfo.error || "start OBS") + "). You can still type names below."]));
          a.request = a.request || "ToggleRecord";
          const req = select(OBS_REQUESTS, a.request);
          const extra = el("div");
          const picker = (list, current, placeholder, chooseText, onSet) => {
            const ctrl = list.length ? select([["", chooseText]].concat(list.map(s => [s, s])), current) : input(current, placeholder);
            const set = () => onSet(ctrl.value);
            ctrl.addEventListener("change", set); ctrl.addEventListener("input", set);
            return ctrl;
          };
          const drawExtra = () => {
            extra.textContent = "";
            if (a.request === "SetCurrentProgramScene") {
              a.data = a.data || { sceneName: "" };
              extra.appendChild(field("Scene", picker(obsInfo.scenes, a.data.sceneName, "Scene name exactly as in OBS", "Choose a scene", v => {
                a.data.sceneName = v;
                if (!v) return;
                b.state = "obs_scene:" + v; syncState();
                if (!b.label || b.label === "Scene") { b.label = v; label.value = v; }
              })));
            } else if (a.request === "ToggleInputMute") {
              a.data = a.data || { inputName: "" };
              extra.appendChild(field("Source", picker(obsInfo.inputs, a.data.inputName, "Source name exactly as in OBS", "Choose a source", v => {
                a.data.inputName = v;
                if (v) { b.state = "obs_muted:" + v; syncState(); }
              })));
            } else {
              delete a.data;
            }
          };
          req.addEventListener("change", () => {
            a.request = req.value; delete a.data;
            const auto = { ToggleRecord: "obs_recording", ToggleStream: "obs_streaming", ToggleReplayBuffer: "obs_replay" }[a.request];
            if (auto) { b.state = auto; syncState(); }
            drawExtra();
          });
          actFields.appendChild(field("Do", req));
          actFields.appendChild(extra);
          drawExtra();
          break;
        }
        case "launch":
          actFields.appendChild(field("App, file or folder", bind(input(a.target, "C:\\Path\\To\\App.exe"), "target"),
            "Full path. %APPDATA% and %LOCALAPPDATA% work. A folder opens in Explorer."));
          actFields.appendChild(field("Arguments (optional)", bind(input(joinArgs(a.args), ""), "args", v => (v.trim() ? splitArgs(v) : undefined))));
          break;
        case "url":
          actFields.appendChild(field("Address", bind(input(a.url, "https://"), "url"), "App links like steam:// or spotify: work too."));
          break;
        case "text":
          actFields.appendChild(field("Text to type", bind(textarea(a.text, "Hello!"), "text"), "A new line presses Enter."));
          break;
        case "theme":
          a.command = a.command || "toggle";
          actFields.appendChild(field("Mode", bind(select(THEME_CMDS, a.command), "command")));
          break;
        case "powershell":
          actFields.appendChild(field("Command", bind(textarea(a.command, "Start-Process notepad"), "command"), "Runs hidden on the PC."));
          break;
        case "page": {
          const others = config.pages.filter(p => p.id !== pageId).map(p => [p.id, p.name || p.id]);
          const ctrl = bind(select([["", "Choose a page"]].concat(others), a.page || ""), "page");
          ctrl.addEventListener("change", () => {
            const pg = config.pages.find(p => p.id === ctrl.value);
            if (pg && (!b.label || b.label === "Page")) { b.label = pg.name || pg.id; label.value = b.label; }
          });
          actFields.appendChild(field("Page", ctrl, "Make new pages with “+ Page” at the top."));
          break;
        }
        case "multi":
          actFields.appendChild(el("p", { class: "hint" }, ["This button runs " + ((a.steps || []).length) +
            " steps. The steps can only be changed in config.json on the PC; everything else can be edited here."]));
          break;
      }
    }
    function syncState() {
      if (b.state && !Array.prototype.some.call(stateSel.options, o => o.value === b.state))
        stateSel.appendChild(el("option", { value: b.state, textContent: b.state }));
      stateSel.value = b.state || "";
    }
    drawAction();

    right.appendChild(field("Light up when", stateSel));
    right.appendChild(field("Lit color", swatchRow(b.on_color, c => (b.on_color = c || undefined), "Auto")));
    const onLabel = input(b.on_label, "Same as label");
    onLabel.addEventListener("input", () => (b.on_label = onLabel.value || undefined));
    right.appendChild(field("Label while lit", onLabel));
    const display = select([["", "Just the label"], ["media", "Song that's playing"], ["volume", "Volume level"]], b.display || "");
    display.addEventListener("change", () => (b.display = display.value || undefined));
    right.appendChild(field("Show", display));

    sheetBody.appendChild(el("div", { class: "sheet-actions" }, [
      el("button", { class: "bar-btn text primary", textContent: "Save", onclick: save }),
      el("button", { class: "bar-btn text", textContent: "Try it", onclick: tryIt }),
      el("button", { class: "bar-btn text", textContent: "Move", onclick: startMove }),
      el("button", { class: "bar-btn text danger", textContent: "Clear slot", onclick: clearSlot }),
    ]));
  }

  function cleaned() {
    const out = clone(b);
    Object.keys(out).forEach(k => (out[k] === undefined || out[k] === "") && delete out[k]);
    if (out.action && !out.action.type) delete out.action;
    return out;
  }
  function writeSlot(value) {
    const c = clone(config);
    const btns = c.pages.find(p => p.id === pageId).buttons;
    while (btns.length <= index) btns.push({});
    btns[index] = value;
    return c;
  }
  async function save() {
    const v = cleaned();
    if (!v.label && !v.icon && !v.display) return toast("Give the button a label or an icon first");
    await saveConfig(writeSlot(v), "Saved");
  }
  async function tryIt() {
    const a = cleaned().action;
    if (!a) return toast("Choose what the button does first");
    if (a.type === "page" || a.type === "back") return toast("Page buttons work once saved");
    try { await api("/api/run", { action: a }); toast("Sent to the PC", true); setTimeout(loadState, 150); }
    catch (e) { toast(e.message); }
  }
  function startMove() {
    closeSheet();
    moveFrom = index;
    render();
    toast("Now tap where it should go", true);
  }
  async function clearSlot() {
    if (!orig.label && !orig.icon) return closeSheet();
    if (!confirm("Clear this button?")) return;
    await saveConfig(writeSlot({}), "Cleared");
  }
}

function swatchRow(value, onPick, noneLabel) {
  const row = el("div", { class: "swatches" });
  SWATCHES.forEach(c => {
    const s = el("button", { type: "button", class: "swatch" + ((value || "") === c ? " sel" : ""),
      style: c ? "background:" + c : "", textContent: c ? "" : (noneLabel || "Default") });
    s.addEventListener("click", () => {
      row.querySelectorAll(".sel").forEach(x => x.classList.remove("sel"));
      s.classList.add("sel");
      onPick(c);
    });
    row.appendChild(s);
  });
  return row;
}

// ---------- pages

function openPageSettings() {
  const page = currentPage();
  const { cols, rows } = gridSize(page);
  const name = input(page.name || page.id, "Page name");
  const nums = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push([String(i), String(i)]); return o; };
  const colSel = select(nums(2, 8), String(cols)), rowSel = select(nums(1, 6), String(rows));
  const isFirst = config.pages[0].id === page.id;
  sheetBody.textContent = "";
  sheetBody.appendChild(el("div", { class: "sheet-head" }, [
    el("p", { class: "sheet-title" }, ["Page settings"]),
    el("button", { class: "bar-btn text", textContent: "Cancel", onclick: closeSheet })]));
  sheetBody.appendChild(field("Name", name));
  sheetBody.appendChild(el("div", { class: "cols" }, [field("Columns", colSel), field("Rows", rowSel)]));
  sheetBody.appendChild(el("p", { class: "hint" }, ["Shrinking the grid hides buttons past the end. They come back if you make it bigger again."]));
  sheetBody.appendChild(el("div", { class: "sheet-actions" }, [
    el("button", { class: "bar-btn text primary", textContent: "Save", onclick: () => {
      const c = clone(config); const p = c.pages.find(x => x.id === pageId);
      p.name = name.value.trim() || p.id; p.cols = +colSel.value; p.rows = +rowSel.value;
      saveConfig(c, "Page saved");
    } }),
    isFirst ? null : el("button", { class: "bar-btn text danger", textContent: "Delete page", onclick: () => {
      if (!confirm("Delete the page “" + (page.name || page.id) + "” and all its buttons?")) return;
      const c = clone(config); c.pages = c.pages.filter(x => x.id !== pageId);
      pageId = c.pages[0].id;
      saveConfig(c, "Page deleted");
    } }),
  ]));
  sheet.hidden = false;
}

async function addPage() {
  const name = prompt("Name for the new page:", "New page");
  if (!name) return;
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "page";
  const base = id; let n = 2;
  while (config.pages.some(p => p.id === id)) id = base + "-" + n++;
  const c = clone(config);
  const { cols, rows } = gridSize(currentPage());
  const buttons = [];
  for (let i = 0; i < cols * rows - 1; i++) buttons.push({});
  buttons.push({ label: "Back", icon: "↩", color: "#14432a", action: { type: "back" } });
  c.pages.push({ id, name, cols, rows, buttons });
  pageId = id;
  saveConfig(c, "Page added. To reach it, add a “Go to another page” button on another page.");
}

// ------------------------------------------------------------------ app lifecycle

async function keepAwake() {
  try { if ("wakeLock" in navigator) await navigator.wakeLock.request("screen"); } catch (_) {}
}
document.addEventListener("pointerdown", () => {
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
  keepAwake();
}, { once: true });

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { loadConfig(); loadState(); keepAwake(); }
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

loadConfig().then(loadState);
setInterval(loadConfig, 3000);  // picks up config.json edits made on the PC
setInterval(loadState, 1000);   // status lights, now playing, volume
setInterval(() => { if (config && isDevicePage(currentPage()) && document.visibilityState === "visible") loadDevices(); }, 2000);
