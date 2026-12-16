"use strict";
// Tablet Deck PC settings app: edit pages and buttons with a mouse, then "Save to tablet".
// Edits are kept in a draft (cfg) until saved; the tablet picks up a saved config within ~3 s.

const $ = id => document.getElementById(id);
const clone = o => JSON.parse(JSON.stringify(o));

function el(tag, props, children) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") e.setAttribute("style", v);
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  (children || []).forEach(c => c != null && c !== false && e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
  return e;
}

async function api(path, body) {
  const opts = { cache: "no-store", headers: { "X-Deck-Client": "settings" } };
  if (body !== undefined) {
    opts.method = "POST";
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* not json */ }
  if (!res.ok) throw new Error((data && data.error) || "HTTP " + res.status);
  return data;
}

let toastTimer;
function toast(msg, bad) {
  const t = $("toast");
  t.textContent = msg;
  t.className = bad ? "err" : "";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 5000 : 2600);
}

// ------------------------------------------------------------------ state

let cfg = null;          // the draft being edited
let savedJSON = "";      // what's on the PC now
let view = { kind: "page", pageId: null };
let selected = null;     // index of the selected button on the current page
let info = {};           // /api/info
let clipboard = null;    // copied button

const isDirty = () => cfg && JSON.stringify(cfg) !== savedJSON;
const page = () => cfg.pages.find(p => p.id === view.pageId);
const gridOf = p => ({ cols: p.cols || cfg.cols || 5, rows: p.rows || cfg.rows || 3 });
const isEmptyBtn = b => !b || (!b.label && !b.icon && !b.display);

function changed() {
  const d = isDirty();
  $("save").disabled = !d;
  $("discard").hidden = !d;
  $("save-state").textContent = d ? "Unsaved changes" : "";
  if (view.kind === "page") drawGrid();
  drawPages();
}

async function loadConfig(keepView) {
  const data = await api("/api/config");
  savedJSON = JSON.stringify(data);
  cfg = data;
  if (!keepView || (view.kind === "page" && !page())) { view = { kind: "page", pageId: cfg.pages[0].id }; selected = null; }
  drawAll();
}

async function save() {
  if (!isDirty()) return;
  try {
    await api("/api/config", cfg);
    savedJSON = JSON.stringify(cfg);
    changed();
    toast("Saved. The tablet updates in a few seconds.");
  } catch (e) {
    toast("Couldn't save: " + e.message, true);
  }
}

$("save").onclick = save;
$("discard").onclick = () => {
  if (!confirm("Throw away the changes you haven't saved?")) return;
  cfg = JSON.parse(savedJSON);
  if (view.kind === "page" && !page()) view = { kind: "page", pageId: cfg.pages[0].id };
  selected = null;
  drawAll();
};
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
});
window.addEventListener("beforeunload", e => { if (isDirty()) { e.preventDefault(); e.returnValue = ""; } });

// Pick up changes made on the tablet (only while nothing here is unsaved).
setInterval(async () => {
  if (!cfg || isDirty() || !$("modal").hidden) return;
  try {
    const data = await api("/api/config");
    const text = JSON.stringify(data);
    if (text !== savedJSON) {
      savedJSON = text; cfg = data;
      if (view.kind === "page" && !page()) { view = { kind: "page", pageId: cfg.pages[0].id }; selected = null; }
      drawAll();
      toast("Updated with changes made on the tablet");
    }
  } catch (_) { /* status chip shows it */ }
}, 3000);

// ------------------------------------------------------------------ status chips

async function refreshInfo() {
  let ok = true;
  try { info = await api("/api/info"); } catch (_) { ok = false; }
  const chips = $("chips");
  chips.textContent = "";
  const chip = (cls, text, title, onclick) => chips.appendChild(el(onclick ? "button" : "span",
    { class: "chip " + cls, title, onclick }, [el("i"), text]));
  if (!ok) { chip("bad", "Deck server not running", "Start Tablet Deck again from the Start menu"); return; }
  chip("ok", "PC ready");
  const goSettings = () => setView({ kind: "settings" });
  if (!info.adb) chip("bad", "adb missing", "Install Android platform-tools (see Settings)", goSettings);
  else if (info.unauthorized && info.unauthorized.length) chip("warn", "Tap “Allow” on the tablet", "Allow USB debugging on the tablet", goSettings);
  else if (!info.tablets.length) chip("warn", "Tablet not plugged in", "Plug the tablet in with a USB cable", goSettings);
  else if (!info.app_installed) chip("warn", "App not on tablet", "Install the Tablet Deck app", goSettings);
  else chip("ok", "Tablet connected");
  if (view.kind === "settings") drawConnectionCard();
}
setInterval(refreshInfo, 2000);

// ------------------------------------------------------------------ sidebar: pages

const PAGE_KINDS = { audio_devices: ["🎧", "Auto"], lyrics: ["🎤", "Auto"] };

function drawPages() {
  const box = $("pages");
  box.textContent = "";
  cfg.pages.forEach((p, i) => {
    const kind = PAGE_KINDS[p.dynamic];
    const mv = (dir, txt, tip) => el("span", { class: "mv", textContent: txt, title: tip, onclick: e => {
      e.stopPropagation();
      const j = i + dir;
      if (j < 0 || j >= cfg.pages.length) return;
      const arr = cfg.pages; const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      changed();
    } });
    box.appendChild(el("button", {
      class: "pg" + (view.kind === "page" && view.pageId === p.id ? " sel" : ""),
      onclick: () => setView({ kind: "page", pageId: p.id }),
    }, [
      el("span", {}, [kind ? kind[0] : i === 0 ? "🏠" : "📁"]),
      el("span", { class: "name" }, [p.name || p.id]),
      i === 0 ? el("span", { class: "tag", title: "Shown first on the tablet" }, ["Home"]) : kind ? el("span", { class: "tag" }, [kind[1]]) : null,
      mv(-1, "▲", "Move up"), mv(1, "▼", "Move down"),
    ]));
  });
  document.querySelectorAll(".navbtn").forEach(b => b.classList.toggle("sel", b.dataset.view === view.kind));
}
document.querySelectorAll(".navbtn").forEach(b => (b.onclick = () => setView({ kind: b.dataset.view })));
$("add-page").onclick = () => newPageDialog();

function setView(v) {
  view = v;
  selected = null;
  drawAll();
}

function drawAll() {
  drawPages();
  $("layout").classList.toggle("wide", view.kind !== "page" || !!(page() && page().dynamic));
  if (view.kind === "settings") drawSettings();
  else if (view.kind === "help") drawHelp();
  else drawPageView();
  drawEditor();
  changed();
}

function makePageId(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "page";
  let id = base, n = 2;
  while (cfg.pages.some(p => p.id === id)) id = base + "-" + n++;
  return id;
}

// Returns the new page's id (or null), via a callback once the dialog closes.
function newPageDialog(onMade) {
  const name = el("input", { value: "", placeholder: "e.g. Games" });
  let kind = "";
  const kinds = [["", "📁", "Buttons", "A folder of your own buttons"],
    ["audio_devices", "🎧", "Audio devices", "Fills itself with your speakers and mics; tap one to switch"],
    ["lyrics", "🎤", "Spotify lyrics", "Shows the words of the song playing in Spotify"]];
  const choices = el("div");
  const drawChoices = () => {
    choices.textContent = "";
    kinds.forEach(([k, ic, t, d]) => choices.appendChild(el("button", { class: "choice" + (k === kind ? " sel" : ""),
      onclick: () => { kind = k; if (!name.value || kinds.some(x => x[2] === name.value)) name.value = k ? t : name.value; drawChoices(); } },
      [el("span", { class: "big" }, [ic]), el("span", {}, [el("b", {}, [t]), el("small", {}, [d])])])));
  };
  drawChoices();
  const from = view.kind === "page" && page() && !page().dynamic ? page() : null;
  const addLink = el("input", { type: "checkbox", checked: !!from });
  openModal("New page", [
    el("label", { class: "lbl" }, ["Name"]), name, choices,
    from ? el("label", { class: "check" }, [addLink, "Add a button that opens it on “" + (from.name || from.id) + "”"]) : null,
    el("div", { class: "btnrow" }, [
      el("button", { class: "btn primary", textContent: "Create page", onclick: () => {
        const n = name.value.trim();
        if (!n) return name.focus();
        const id = makePageId(n);
        const p = { id, name: n };
        if (kind) { p.dynamic = kind; p.buttons = []; } else {
          const { cols, rows } = gridOf(from || cfg.pages[0]);
          p.buttons = [];
          for (let i = 0; i < cols * rows - 1; i++) p.buttons.push({});
          p.buttons.push({ label: "Back", icon: "↩", color: "#14432a", action: { type: "back" } });
        }
        cfg.pages.push(p);
        if (from && addLink.checked && !onMade) {
          const slot = firstEmpty(from);
          if (slot >= 0) from.buttons[slot] = { label: n, icon: kind ? kinds.find(k => k[0] === kind)[1] : "📁", color: "#14432a", action: { type: "page", page: id } };
        }
        closeModal();
        if (onMade) return onMade(id);
        setView({ kind: "page", pageId: id });
        toast("Page created. Click Save to send it to the tablet.");
      } }),
      el("button", { class: "btn ghost", textContent: "Cancel", onclick: closeModal }),
    ]),
  ]);
  name.focus();
}

function firstEmpty(p) {
  const { cols, rows } = gridOf(p);
  for (let i = 0; i < cols * rows; i++) if (isEmptyBtn(p.buttons[i])) { while (p.buttons.length <= i) p.buttons.push({}); return i; }
  return -1;
}

// ------------------------------------------------------------------ page view (center)

function drawPageView() {
  const p = page();
  const c = $("center");
  c.textContent = "";
  const isHome = cfg.pages[0] === p;
  const nameIn = el("input", { class: "name-in", value: p.name || p.id, oninput: () => { p.name = nameIn.value; changed(); } });
  const nums = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; };
  const { cols, rows } = gridOf(p);
  const sel = (vals, cur, on) => { const s = el("select", { class: "mini", onchange: () => on(+s.value) }); vals.forEach(v => s.appendChild(el("option", { value: v, textContent: v }))); s.value = cur; return s; };
  c.appendChild(el("div", { class: "page-head" }, [
    el("div", { class: "grow" }, [nameIn, el("div", { class: "sub" }, [isHome ? "Home page: the tablet opens on this one" : "Page id: " + p.id])]),
    p.dynamic ? null : el("div", {}, [el("span", { class: "lbl" }, ["Columns"]), sel(nums(2, 8), cols, v => { p.cols = v; drawGrid(); changed(); })]),
    p.dynamic ? null : el("div", {}, [el("span", { class: "lbl" }, ["Rows"]), sel(nums(1, 6), rows, v => { p.rows = v; drawGrid(); changed(); })]),
    isHome ? el("button", { class: "btn ghost small", textContent: "Make home page", hidden: true }) :
      el("button", { class: "btn ghost small", textContent: "Make home page", onclick: () => {
        cfg.pages.splice(cfg.pages.indexOf(p), 1); cfg.pages.unshift(p); drawAll();
      } }),
    cfg.pages.length > 1 ? el("button", { class: "btn danger small", textContent: "Delete page", onclick: () => deletePage(p) }) : null,
  ]));

  if (p.dynamic) {
    const d = p.dynamic === "lyrics"
      ? ["🎤", "Spotify lyrics", "This page shows the words of the song playing in Spotify, highlighted as it plays, with Previous / Play / Next buttons underneath. There's nothing to set up."]
      : ["🎧", "Audio devices", "This page fills itself with your PC's speakers, headphones and microphones. Tap one on the tablet to make it the default. There's nothing to set up."];
    c.appendChild(el("div", { class: "card dyn" }, [el("div", { class: "big" }, [d[0]]), el("h3", {}, [d[1]]), el("p", {}, [d[2]])]));
    const hide = el("input", { value: (cfg.hide_audio_devices || ["Steam Streaming"]).join(", "),
      oninput: () => { cfg.hide_audio_devices = hide.value.split(",").map(s => s.trim()).filter(Boolean); changed(); } });
    if (p.dynamic === "audio_devices") c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Hide devices"]),
      el("p", {}, ["Devices whose name contains any of these words won't show (separate with commas)."]), hide]));
    return;
  }
  c.appendChild(el("div", { id: "tablet", class: "tablet" }));
  c.appendChild(el("div", { class: "below" }, ["Click a button to edit it · drag to move it · click an empty slot to add one · Save sends it all to the tablet"]));
  drawGrid();
}

function deletePage(p) {
  const links = [];
  cfg.pages.forEach(q => (q.buttons || []).forEach(b => { if (b && b.action && b.action.type === "page" && b.action.page === p.id) links.push(q.name || q.id); }));
  const msg = "Delete the page “" + (p.name || p.id) + "” and its buttons?" + (links.length ? "\n\nButtons on " + links.join(", ") + " open it; they'll stop working." : "");
  if (!confirm(msg)) return;
  cfg.pages.splice(cfg.pages.indexOf(p), 1);
  setView({ kind: "page", pageId: cfg.pages[0].id });
}

const SUBS = { media: "♪ song name", volume: "volume %" };
let dragFrom = null;

function drawGrid() {
  const t = $("tablet");
  if (!t || view.kind !== "page") return;
  const p = page();
  if (!p || p.dynamic) return;
  const { cols, rows } = gridOf(p);
  t.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  t.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  t.textContent = "";
  for (let i = 0; i < cols * rows; i++) {
    const b = p.buttons[i];
    const empty = isEmptyBtn(b);
    const key = el("button", { class: "key" + (empty ? " empty" : "") + (selected === i ? " sel" : "") + (!empty && b.action && b.action.type === "page" ? " page" : ""),
      title: empty ? "Add a button here" : describe(b), draggable: !empty });
    if (empty) key.textContent = "+";
    else {
      if (b.color) key.style.setProperty("--kbg", b.color);
      key.appendChild(el("span", { class: "ic" }, [b.icon || ""]));
      if (b.label) key.appendChild(el("span", { class: "lb" }, [b.label]));
      if (b.display) key.appendChild(el("span", { class: "sb" }, [SUBS[b.display] || ""]));
      if (b.state) key.appendChild(el("span", { class: "lamp", title: "Lights up" }));
    }
    key.onclick = () => { selected = i; drawGrid(); drawEditor(); };
    key.ondragstart = e => { dragFrom = i; key.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; };
    key.ondragend = () => { dragFrom = null; key.classList.remove("dragging"); };
    key.ondragover = e => { if (dragFrom !== null && dragFrom !== i) { e.preventDefault(); key.classList.add("drop"); } };
    key.ondragleave = () => key.classList.remove("drop");
    key.ondrop = e => {
      e.preventDefault();
      if (dragFrom === null || dragFrom === i) return;
      while (p.buttons.length <= Math.max(i, dragFrom)) p.buttons.push({});
      const tmp = p.buttons[dragFrom]; p.buttons[dragFrom] = p.buttons[i]; p.buttons[i] = tmp;
      selected = i; dragFrom = null;
      changed(); drawEditor();
    };
    t.appendChild(key);
  }
  if (p.buttons.length > cols * rows && p.buttons.slice(cols * rows).some(b => !isEmptyBtn(b))) {
    t.title = "Some buttons are hidden because the grid is smaller than before. Make it bigger to see them.";
  }
}

// ------------------------------------------------------------------ option lists

const ACTION_TYPES = [
  ["", "Nothing"], ["page", "📁 Open a page (folder)"], ["back", "↩ Go back"],
  ["media", "⏯ Media: play / pause, next, previous"], ["audio", "🔊 Volume, mute, microphone"],
  ["discord", "💬 Discord: mute, deafen, screenshare"], ["launch", "🚀 Open an app, file or folder"],
  ["url", "🌐 Open a website or link"], ["hotkey", "⌨️ Press a keyboard shortcut"], ["text", "✍️ Type text"],
  ["theme", "🌓 Dark / light mode"], ["powershell", "🖥 Run a PowerShell command"], ["multi", "🔗 Several actions in a row"],
];
const STEP_TYPES = ACTION_TYPES.filter(t => !["page", "back", "multi", ""].includes(t[0])).concat([["delay", "⏱ Wait"]]);
const MEDIA_CMDS = [["play_pause", "Play / pause"], ["next", "Next track"], ["previous", "Previous track"], ["play", "Play"], ["pause", "Pause"]];
const MEDIA_TARGETS = [["", "Use the main setting (hold a media button on the tablet to change)"], ["all", "Whatever is playing"], ["spotify", "Spotify only"]];
const AUDIO_CMDS = [["toggle_mic_mute", "Microphone mute on / off"], ["toggle_mute", "PC sound mute on / off"], ["volume_up", "Volume up"],
  ["volume_down", "Volume down"], ["set_volume", "Set volume to…"], ["mic_mute", "Mute microphone"], ["mic_unmute", "Unmute microphone"],
  ["mute", "Mute PC sound"], ["unmute", "Unmute PC sound"]];
const DISCORD_CMDS = [["mute", "Mute / unmute"], ["deafen", "Deafen / undeafen"], ["screenshare", "Share screen / stop sharing"]];
const THEME_CMDS = [["toggle", "Switch between dark and light"], ["dark", "Dark"], ["light", "Light"]];
const STATES = [["", "Never"], ["mic_muted", "Microphone is muted"], ["pc_muted", "PC sound is muted"], ["media_playing", "Music is playing"],
  ["dark_mode", "Dark mode is on"], ["discord_muted", "Discord: muted"], ["discord_deafened", "Discord: deafened"],
  ["discord_streaming", "Discord: sharing screen"], ["discord_in_voice", "Discord: in a voice channel"]];
const DISPLAYS = [["", "Just the label"], ["media", "Name of the song playing"], ["volume", "Volume level"]];
// Picking one of these actions suggests a matching light, if the button doesn't have one yet.
const AUTO_STATE = {
  "audio:toggle_mic_mute": ["mic_muted", "Mic muted", "#b91c1c"], "audio:toggle_mute": ["pc_muted", "PC muted", "#b91c1c"],
  "discord:mute": ["discord_muted", "Muted", "#b91c1c"], "discord:deafen": ["discord_deafened", "Deafened", "#b91c1c"],
  "discord:screenshare": ["discord_streaming", "Stop sharing", "#b91c1c"], "theme:toggle": ["dark_mode", "", ""],
};
const AUTO_STATE_KEYS = Object.values(AUTO_STATE).map(v => v[0]);

const SWATCHES = ["#1e3a5f", "#2a2f3a", "#374151", "#3b2a6b", "#5b2148", "#4a1d1d", "#7c2d12", "#3d3520", "#14432a", "#1a3d2b", "#0f4c5c", "#b91c1c", "#15803d", "#2563eb"];
const EMOJI = ("⏯ ⏮ ⏭ ⏸ ▶️ ⏹ ⏺ 🔊 🔉 🔈 🔇 🎙 🎧 🎤 🎵 🎶 📻 🎬 🎥 📷 📸 🖥 💻 ⌨️ 🖱 🖨 📱 🔋 🔌 💡 " +
  "💬 📞 📧 ✉️ 📨 📣 🔔 🔕 👋 👍 👎 👏 🙏 😀 😂 😎 🤔 😴 🥳 😡 💀 👀 ❤️ 🔥 ⭐ ✨ ⚡ 💥 🎉 " +
  "🎮 🕹 🎯 🏆 🎲 ♟ 🧩 👾 🚀 🛸 ⚔️ 🛡 🏹 🔫 💣 🧨 🌐 🔍 🔎 🔒 🔓 🔑 ⚙️ 🔧 🛠 🧰 " +
  "📁 📂 📄 📋 📝 ✏️ ✂️ 📌 📎 🗂 🗑 💾 📊 📈 📅 ⏰ ⏱ ⌛ 🌓 🌙 ☀️ ☕ 🍕 🏠 🛒 💰 " +
  "✅ ❌ ⚠️ ❓ ❗ ➕ ➖ ↩ ↪ ⬆️ ⬇️ ⬅️ ➡️ 🔁 🔀 🔄 🟥 🟧 🟨 🟩 🟦 🟪 ⬛ ⬜").split(" ");

const PRESETS = [
  ["Media", [
    ["Play / pause (shows song)", { label: "Play / Pause", icon: "⏯", color: "#1e3a5f", action: { type: "media", command: "play_pause" }, display: "media" }],
    ["Next track", { label: "Next", icon: "⏭", color: "#1e3a5f", action: { type: "media", command: "next" } }],
    ["Previous track", { label: "Previous", icon: "⏮", color: "#1e3a5f", action: { type: "media", command: "previous" } }],
  ]],
  ["Sound and mic", [
    ["Mic mute (lights up)", { label: "Mic", icon: "🎙", on_label: "Mic muted", on_icon: "🔇", color: "#3b2a6b", action: { type: "audio", command: "toggle_mic_mute" }, state: "mic_muted" }],
    ["Mute PC sound (lights up)", { label: "Mute PC", icon: "🔊", on_label: "PC muted", on_icon: "🔇", color: "#2a2f3a", action: { type: "audio", command: "toggle_mute" }, state: "pc_muted" }],
    ["Volume up (shows level)", { label: "Vol +", icon: "🔊", color: "#2a2f3a", action: { type: "audio", command: "volume_up", step: 5 }, display: "volume" }],
    ["Volume down (shows level)", { label: "Vol −", icon: "🔉", color: "#2a2f3a", action: { type: "audio", command: "volume_down", step: 5 }, display: "volume" }],
  ]],
  ["Discord", [
    ["Discord mute", { label: "Mute", icon: "🎙", color: "#3b2a6b", action: { type: "discord", command: "mute" }, state: "discord_muted", on_label: "Muted", on_color: "#b91c1c" }],
    ["Discord deafen", { label: "Deafen", icon: "🎧", color: "#3b2a6b", action: { type: "discord", command: "deafen" }, state: "discord_deafened", on_label: "Deafened", on_color: "#b91c1c" }],
    ["Discord screenshare (main monitor)", { label: "Screenshare", icon: "🖥", color: "#3b2a6b", action: { type: "discord", command: "screenshare", screen: "Screen 1" }, state: "discord_streaming", on_label: "Stop sharing", on_color: "#b91c1c" }],
  ]],
  ["Windows", [
    ["Screenshot", { label: "Screenshot", icon: "✂️", color: "#2a2f3a", action: { type: "hotkey", keys: "win+shift+s" } }],
    ["Task Manager", { label: "Task Manager", icon: "📊", color: "#2a2f3a", action: { type: "hotkey", keys: "ctrl+shift+esc" } }],
    ["Show desktop", { label: "Desktop", icon: "🖥", color: "#2a2f3a", action: { type: "hotkey", keys: "win+d" } }],
    ["Lock PC", { label: "Lock PC", icon: "🔒", color: "#2a2f3a", action: { type: "powershell", command: "rundll32.exe user32.dll,LockWorkStation" } }],
    ["Dark mode (lights up)", { label: "Dark mode", icon: "🌓", color: "#2a2f3a", action: { type: "theme", command: "toggle" }, state: "dark_mode" }],
    ["Copy", { label: "Copy", icon: "📋", action: { type: "hotkey", keys: "ctrl+c" } }],
    ["Paste", { label: "Paste", icon: "📥", action: { type: "hotkey", keys: "ctrl+v" } }],
    ["Emoji panel", { label: "Emoji", icon: "😀", action: { type: "hotkey", keys: "win+." } }],
  ]],
  ["Pages", [
    ["Back", { label: "Back", icon: "↩", color: "#14432a", action: { type: "back" } }],
    ["Audio devices page", { label: "Audio devices", icon: "🎧", color: "#0f4c5c", action: { type: "page", page: "" }, _dyn: "audio_devices" }],
    ["Lyrics page", { label: "Lyrics", icon: "🎤", color: "#1a3d2b", action: { type: "page", page: "" }, _dyn: "lyrics" }],
  ]],
];

// One-line description of what a button does (tooltip on the preview).
function describe(b) {
  const a = b.action || {};
  const pick = (list, v) => (list.find(x => x[0] === v) || [, v])[1];
  switch (a.type) {
    case "page": { const p = cfg.pages.find(x => x.id === a.page); return "Opens the page " + (p ? p.name || p.id : "(missing!)"); }
    case "back": return "Goes back a page";
    case "media": return pick(MEDIA_CMDS, a.command) + (a.target ? " (" + a.target + ")" : "");
    case "audio": return pick(AUDIO_CMDS, a.command);
    case "discord": return "Discord: " + pick(DISCORD_CMDS, a.command);
    case "launch": return "Opens " + a.target;
    case "url": return "Opens " + a.url;
    case "hotkey": return "Presses " + a.keys;
    case "text": return "Types: " + a.text;
    case "theme": return pick(THEME_CMDS, a.command);
    case "powershell": return "Runs: " + a.command;
    case "multi": return (a.steps || []).length + " actions in a row";
    default: return "Does nothing yet";
  }
}

// ------------------------------------------------------------------ form helpers

function field(label, control, hint) {
  return el("div", { class: "field" }, [label ? el("label", { class: "lbl" }, [label]) : null, control, hint ? el("div", { class: "hint" }, [hint]) : null]);
}
function select(options, value, onchange) {
  const s = el("select");
  options.forEach(o => s.appendChild(el("option", { value: o[0], textContent: o[1] })));
  if (value != null && value !== "" && !options.some(o => o[0] === value)) s.appendChild(el("option", { value, textContent: value }));
  s.value = value == null ? "" : value;
  if (onchange) s.onchange = () => onchange(s.value);
  return s;
}
function text(obj, key, placeholder, opts) {
  opts = opts || {};
  const i = el(opts.area ? "textarea" : "input", { value: obj[key] == null ? "" : (opts.fmt ? opts.fmt(obj[key]) : obj[key]), placeholder: placeholder || "" });
  if (opts.type) i.type = opts.type;
  i.oninput = () => {
    const v = opts.parse ? opts.parse(i.value) : i.value;
    if (v === "" || v === undefined) delete obj[key]; else obj[key] = v;
    changed();
    if (opts.after) opts.after();
  };
  return i;
}
function swatches(obj, key, noneText) {
  const row = el("div", { class: "swatches" });
  const draw = () => {
    row.textContent = "";
    row.appendChild(el("button", { class: "sw none" + (!obj[key] ? " sel" : ""), textContent: noneText, onclick: () => { delete obj[key]; changed(); draw(); } }));
    SWATCHES.forEach(c => row.appendChild(el("button", { class: "sw" + (obj[key] === c ? " sel" : ""), style: "background:" + c, title: c,
      onclick: () => { obj[key] = c; changed(); draw(); } })));
    const custom = el("input", { type: "color", value: obj[key] || "#23262d", title: "Any color",
      oninput: () => { obj[key] = custom.value; changed(); } });
    custom.onchange = draw;
    row.appendChild(custom);
  };
  draw();
  return row;
}
function splitArgs(str) {
  const out = []; const re = /"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(str))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}
const joinArgs = args => (args || []).map(a => /\s/.test(a) ? '"' + a + '"' : a).join(" ");

// ------------------------------------------------------------------ button editor (right panel)

function drawEditor() {
  const ed = $("editor");
  ed.textContent = "";
  if (view.kind !== "page" || !page() || page().dynamic) return;
  const p = page();
  if (selected === null) {
    ed.appendChild(el("div", { class: "empty-ed" }, [el("div", { class: "big" }, ["👈"]), "Click a button on the tablet picture to edit it, or click an empty slot to add one."]));
    return;
  }
  while (p.buttons.length <= selected) p.buttons.push({});
  let b = p.buttons[selected];
  const isNew = isEmptyBtn(b);

  ed.appendChild(el("div", { class: "ed-head" }, [
    el("h2", {}, [isNew ? "New button" : "Edit button"]),
    el("button", { class: "icon-btn", textContent: "✕", title: "Close", onclick: () => { selected = null; drawGrid(); drawEditor(); } }),
  ]));

  // Preset
  const preset = el("select");
  preset.appendChild(el("option", { value: "", textContent: isNew ? "Start from a ready-made button…" : "Replace with a ready-made button…" }));
  PRESETS.forEach((g, gi) => {
    const og = el("optgroup", { label: g[0] });
    g[1].forEach((x, xi) => og.appendChild(el("option", { value: gi + ":" + xi, textContent: x[0] })));
    preset.appendChild(og);
  });
  preset.onchange = () => {
    if (!preset.value) return;
    const [gi, xi] = preset.value.split(":").map(Number);
    const nb = clone(PRESETS[gi][1][xi][1]);
    if (nb._dyn) {
      let target = cfg.pages.find(x => x.dynamic === nb._dyn);
      if (!target) {
        const name = nb.label;
        target = { id: makePageId(name), name, dynamic: nb._dyn, buttons: [] };
        cfg.pages.push(target);
      }
      nb.action.page = target.id;
      delete nb._dyn;
    }
    p.buttons[selected] = nb;
    changed(); drawEditor();
  };
  ed.appendChild(field(null, preset));

  // Look
  const look = el("div", { class: "sec" }, [el("div", { class: "sec-t" }, ["Look"])]);
  const label = text(b, "label", "Text on the button");
  const icon = text(b, "icon", "Emoji or a few letters");
  look.appendChild(el("div", { class: "two" }, [field("Label", label), field("Icon", icon)]));
  const emojis = el("div", { class: "emojis" });
  EMOJI.forEach(em => emojis.appendChild(el("button", { textContent: em, title: em, onclick: () => { b.icon = em; icon.value = em; changed(); } })));
  look.appendChild(emojis);
  look.appendChild(el("div", { class: "hint" }, ["More emoji: click the Icon box and press Win + . (full stop)."]));
  look.appendChild(field("Color", swatches(b, "color", "Default")));
  ed.appendChild(look);

  // Action
  const act = el("div", { class: "sec" }, [el("div", { class: "sec-t" }, ["When pressed"])]);
  actionEditor(b, "action", act, false, () => drawLights());
  ed.appendChild(act);

  // Lights + display
  const lights = el("div", { class: "sec" });
  function drawLights() {
    lights.textContent = "";
    lights.appendChild(el("div", { class: "sec-t" }, ["Status light"]));
    const st = select(STATES, b.state || "", v => { if (v) b.state = v; else delete b.state; changed(); drawLights(); });
    lights.appendChild(field("Light up when", st, "The button changes color while this is true."));
    if (b.state) {
      lights.appendChild(field("Color when lit", swatches(b, "on_color", "Auto")));
      lights.appendChild(el("div", { class: "two" }, [field("Label when lit", text(b, "on_label", "Same as label")), field("Icon when lit", text(b, "on_icon", "Same as icon"))]));
    }
    lights.appendChild(field("Small text under the label", select(DISPLAYS, b.display || "", v => { if (v) b.display = v; else delete b.display; changed(); })));
  }
  drawLights();
  ed.appendChild(lights);

  // Buttons
  ed.appendChild(el("div", { class: "sec" }, [el("div", { class: "btnrow" }, [
    el("button", { class: "btn", textContent: "▶ Test on PC", title: "Runs this action on the PC now, without saving", onclick: async () => {
      const a = b.action;
      if (!a || !a.type) return toast("Choose what the button does first", true);
      if (a.type === "page" || a.type === "back") return toast("Page buttons work on the tablet once saved");
      try { await api("/api/run", { action: a }); toast("Done"); } catch (e) { toast(e.message, true); }
    } }),
    el("button", { class: "btn ghost", textContent: "Copy", onclick: () => { clipboard = clone(b); toast("Copied. Select a slot and click Paste."); drawEditor(); } }),
    clipboard ? el("button", { class: "btn ghost", textContent: "Paste", onclick: () => { p.buttons[selected] = clone(clipboard); changed(); drawEditor(); } }) : null,
    isNew ? null : el("button", { class: "btn danger", textContent: "Remove", onclick: () => { p.buttons[selected] = {}; changed(); drawEditor(); } }),
  ])]));
}

// Edits holder[key], an action. Steps of a "multi" action use the same editor (isStep = true).
function actionEditor(holder, key, box, isStep, onActionChange) {
  const wrap = el("div");
  box.appendChild(wrap);
  const draw = () => {
    wrap.textContent = "";
    const a = holder[key] || {};
    const types = (isStep ? STEP_TYPES : ACTION_TYPES).slice();
    if (a.type === "obs") types.push(["obs", "OBS (edit in config.json)"]);
    wrap.appendChild(field(isStep ? null : "Action", select(types, a.type || "", t => {
      holder[key] = t ? defaults(t) : undefined;
      if (!t) delete holder[key];
      if (!isStep) autoLight(holder);
      changed(); draw();
      if (onActionChange) onActionChange();
    })));
    const f = el("div");
    wrap.appendChild(f);
    const onCmd = () => { if (!isStep) { autoLight(holder); if (onActionChange) onActionChange(); } };
    switch (a.type) {
      case "page": {
        const others = cfg.pages.filter(p => p.id !== view.pageId).map(p => [p.id, p.name || p.id]);
        f.appendChild(field("Page", el("div", { class: "inrow" }, [
          select([["", "Choose a page…"]].concat(others), a.page || "", v => {
            a.page = v; const pg = cfg.pages.find(p => p.id === v);
            if (pg && (!holder.label || holder.label === "Page")) holder.label = pg.name || pg.id;
            changed(); drawEditor();
          }),
          el("button", { class: "btn ghost", textContent: "+ New", onclick: () => newPageDialog(id => { a.page = id; holder.label = holder.label || cfg.pages.find(p => p.id === id).name; holder.icon = holder.icon || "📁"; changed(); drawAll(); }) }),
        ])));
        break;
      }
      case "back":
        f.appendChild(el("div", { class: "hint" }, ["Goes back to the page you came from."]));
        break;
      case "media":
        f.appendChild(field("Control", select(MEDIA_CMDS, a.command, v => { a.command = v; changed(); })));
        f.appendChild(field("Which app", select(MEDIA_TARGETS, a.target || "", v => { if (v) a.target = v; else delete a.target; changed(); })));
        break;
      case "audio": {
        const extra = el("div");
        const drawExtra = () => {
          extra.textContent = "";
          if (a.command === "set_volume") { if (a.value == null) a.value = 50; extra.appendChild(field("Volume %", text(a, "value", "50", { type: "number", parse: v => v === "" ? "" : Math.max(0, Math.min(100, +v)) }))); }
          if (a.command === "volume_up" || a.command === "volume_down") { if (!a.step) a.step = 5; extra.appendChild(field("Step %", text(a, "step", "5", { type: "number", parse: v => v === "" ? "" : Math.max(1, Math.min(50, +v)) }))); }
        };
        f.appendChild(field("Do", select(AUDIO_CMDS, a.command, v => { a.command = v; delete a.value; delete a.step; drawExtra(); changed(); onCmd(); })));
        f.appendChild(extra);
        drawExtra();
        break;
      }
      case "discord": {
        const extra = el("div");
        const drawExtra = () => {
          extra.textContent = "";
          if (a.command !== "screenshare") { delete a.screen; return; }
          a.screen = a.screen || "Screen 1";
          extra.appendChild(field("Which screen", select([["Screen 1", "Screen 1 (usually your main monitor)"], ["Screen 2", "Screen 2"], ["Screen 3", "Screen 3"]], a.screen, v => { a.screen = v; changed(); }),
            "Press again while sharing to stop. You need to be in a voice channel."));
        };
        f.appendChild(field("Do", select(DISCORD_CMDS, a.command, v => { a.command = v; drawExtra(); changed(); onCmd(); })));
        f.appendChild(extra);
        f.appendChild(el("div", { class: "hint" }, ["Presses Discord's own buttons, so it works while a game is focused. Discord has to be open."]));
        drawExtra();
        break;
      }
      case "launch": {
        const target = text(a, "target", "C:\\Path\\To\\App.exe");
        const setTarget = (v, name) => {
          a.target = v; target.value = v; changed();
          if (!isStep && name && (!holder.label || holder.label === "")) { holder.label = name; drawEditor(); }
        };
        f.appendChild(field("App, file or folder", target, "%APPDATA% and %LOCALAPPDATA% work in paths. A folder opens in File Explorer."));
        f.appendChild(el("div", { class: "btnrow" }, [
          el("button", { class: "btn small", textContent: "Pick an installed app…", onclick: () => pickApp(setTarget) }),
          el("button", { class: "btn small ghost", textContent: "Browse for a file…", onclick: () => browse("file", setTarget) }),
          el("button", { class: "btn small ghost", textContent: "Choose a folder…", onclick: () => browse("folder", setTarget) }),
        ]));
        f.appendChild(field("Extra arguments (optional)", text(a, "args", "", { fmt: joinArgs, parse: v => v.trim() ? splitArgs(v) : "" })));
        break;
      }
      case "url":
        f.appendChild(field("Address", text(a, "url", "https://"), "App links like steam://, spotify: or discord:// work too."));
        break;
      case "hotkey":
        f.appendChild(field("Keys", hotkeyInput(a), "Click Record and press the shortcut, or type it: ctrl+shift+m, alt+f4, f13, win+d…"));
        break;
      case "text":
        f.appendChild(field("Text to type", text(a, "text", "Hello!", { area: true }), "Typed into whatever window is focused on the PC. A new line presses Enter."));
        break;
      case "theme":
        f.appendChild(field("Mode", select(THEME_CMDS, a.command, v => { a.command = v; changed(); onCmd(); })));
        break;
      case "powershell":
        f.appendChild(field("Command", text(a, "command", "Start-Process notepad", { area: true })));
        f.appendChild(el("label", { class: "check" }, [el("input", { type: "checkbox", checked: !!a.show, onchange: e => { if (e.target.checked) a.show = true; else delete a.show; changed(); } }), "Show the PowerShell window"]));
        break;
      case "delay":
        f.appendChild(field("Wait (milliseconds)", text(a, "ms", "500", { type: "number", parse: v => v === "" ? "" : Math.max(0, +v) })));
        break;
      case "multi": {
        a.steps = a.steps || [];
        const list = el("div", { class: "steps" });
        const drawSteps = () => {
          list.textContent = "";
          a.steps.forEach((s, i) => {
            const card = el("div", { class: "step" });
            const move = (d) => { const j = i + d; if (j < 0 || j >= a.steps.length) return; const t = a.steps[i]; a.steps[i] = a.steps[j]; a.steps[j] = t; changed(); drawSteps(); };
            card.appendChild(el("div", { class: "step-h" }, ["Step " + (i + 1), el("span", { class: "spacer" }),
              el("button", { class: "icon-btn", textContent: "▲", title: "Move up", onclick: () => move(-1) }),
              el("button", { class: "icon-btn", textContent: "▼", title: "Move down", onclick: () => move(1) }),
              el("button", { class: "icon-btn", textContent: "✕", title: "Remove step", onclick: () => { a.steps.splice(i, 1); changed(); drawSteps(); } })]));
            actionEditor(a.steps, i, card, true);
            list.appendChild(card);
          });
          list.appendChild(el("button", { class: "btn small ghost", style: "margin-top:8px", textContent: "+ Add a step",
            onclick: () => { a.steps.push(defaults("hotkey")); changed(); drawSteps(); } }));
        };
        drawSteps();
        f.appendChild(list);
        f.appendChild(field("Pause between steps (ms)", text(a, "delay_ms", "50", { type: "number", parse: v => v === "" ? "" : Math.max(0, +v) })));
        break;
      }
      case "obs":
        f.appendChild(el("div", { class: "warnline" }, ["OBS buttons can only be changed in config.json."]));
        break;
    }
  };
  draw();
}

function defaults(t) {
  return { media: { type: t, command: "play_pause" }, audio: { type: t, command: "toggle_mic_mute" },
    discord: { type: t, command: "mute" }, theme: { type: t, command: "toggle" }, multi: { type: t, steps: [] },
    delay: { type: t, ms: 500 }, page: { type: t, page: "" } }[t] || { type: t };
}

function autoLight(b) {
  const a = b.action;
  const auto = a && AUTO_STATE[a.type + ":" + a.command];
  if (b.state && !AUTO_STATE_KEYS.includes(b.state)) return;  // the user picked their own light
  if (auto) {
    b.state = auto[0];
    if (auto[1]) b.on_label = auto[1]; else delete b.on_label;
    if (auto[2]) b.on_color = auto[2]; else delete b.on_color;
  } else if (b.state) {
    delete b.state; delete b.on_label; delete b.on_color;
  }
}

function hotkeyInput(a) {
  const inp = text(a, "keys", "ctrl+shift+m");
  const btn = el("button", { class: "btn" , textContent: "⏺ Record" });
  let rec = null;
  const stop = () => { window.removeEventListener("keydown", rec, true); rec = null; btn.textContent = "⏺ Record"; btn.classList.remove("rec"); };
  btn.onclick = () => {
    if (rec) return stop();
    btn.textContent = "Press keys…"; btn.classList.add("rec");
    rec = e => {
      e.preventDefault(); e.stopPropagation();
      const k = keyName(e);
      if (!k) return;  // a modifier on its own: wait for the real key
      const mods = [];
      if (e.ctrlKey) mods.push("ctrl"); if (e.shiftKey) mods.push("shift"); if (e.altKey) mods.push("alt"); if (e.metaKey) mods.push("win");
      a.keys = mods.concat([k]).join("+");
      inp.value = a.keys;
      changed(); stop();
    };
    window.addEventListener("keydown", rec, true);
  };
  return el("div", { class: "inrow" }, [inp, btn]);
}

function keyName(e) {
  const c = e.code;
  if (/^Key[A-Z]$/.test(c)) return c.slice(3).toLowerCase();
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (/^F\d+$/.test(c)) return c.toLowerCase();
  if (/^Numpad\d$/.test(c)) return "num" + c.slice(6);
  return {
    Space: "space", Enter: "enter", NumpadEnter: "enter", Escape: "esc", Tab: "tab", Backspace: "backspace", Delete: "delete",
    Insert: "insert", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown", ArrowLeft: "left", ArrowRight: "right",
    ArrowUp: "up", ArrowDown: "down", PrintScreen: "printscreen", Pause: "pause", CapsLock: "capslock", ContextMenu: "menu",
    NumpadAdd: "add", NumpadSubtract: "subtract", NumpadMultiply: "multiply", NumpadDivide: "divide", NumpadDecimal: "decimal",
    MediaPlayPause: "media_play_pause", MediaTrackNext: "media_next", MediaTrackPrevious: "media_prev", MediaStop: "media_stop",
    AudioVolumeUp: "volume_up", AudioVolumeDown: "volume_down", AudioVolumeMute: "volume_mute",
    Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Backquote: "`",
    Backslash: "\\", Comma: ",", Period: ".", Slash: "/",
  }[c] || null;
}

async function browse(kind, set) {
  toast("A " + (kind === "folder" ? "folder" : "file") + " picker opened on your PC");
  try {
    const r = await api("/api/browse", { kind });
    if (r.path) set(r.path, r.path.split("\\").pop().replace(/\.(exe|lnk|bat|cmd|url)$/i, ""));
  } catch (e) { toast(e.message, true); }
}

let appsCache = null;
async function pickApp(set) {
  const search = el("input", { placeholder: "Search your apps…" });
  const list = el("div", { class: "applist" }, [el("div", { class: "hint" }, ["Loading your apps…"])]);
  openModal("Pick an app", [search, list, el("div", { class: "btnrow" }, [el("button", { class: "btn ghost", textContent: "Cancel", onclick: closeModal })])]);
  search.focus();
  try { appsCache = appsCache || await api("/api/apps"); }
  catch (e) { list.textContent = ""; list.appendChild(el("div", { class: "warnline" }, ["Couldn't list apps: " + e.message])); return; }
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.textContent = "";
    appsCache.filter(a => !q || a.name.toLowerCase().includes(q)).slice(0, 300).forEach(a =>
      list.appendChild(el("button", { textContent: a.name, onclick: () => { closeModal(); set(a.target, a.name); } })));
    if (!list.children.length) list.appendChild(el("div", { class: "hint" }, ["No app matches. Try “Browse for a file…” instead."]));
  };
  search.oninput = draw;
  draw();
}

// ------------------------------------------------------------------ modal

function openModal(title, children) {
  const box = $("modal-box");
  box.textContent = "";
  box.appendChild(el("h3", {}, [title]));
  children.forEach(c => c && box.appendChild(c));
  $("modal").hidden = false;
}
function closeModal() { $("modal").hidden = true; $("modal-box").textContent = ""; }
$("modal").addEventListener("mousedown", e => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("modal").hidden) closeModal(); });

// ------------------------------------------------------------------ settings view

function drawSettings() {
  const c = $("center");
  c.textContent = "";
  c.appendChild(el("h2", { style: "margin-top:0" }, ["Settings"]));
  c.appendChild(el("div", { id: "conn" }));
  drawConnectionCard();

  const auto = el("input", { type: "checkbox", checked: !!info.autostart });
  auto.onchange = async () => {
    try { const r = await api("/api/autostart", { on: auto.checked }); auto.checked = r.autostart; toast(r.autostart ? "Tablet Deck will start with Windows" : "Tablet Deck won't start with Windows any more"); }
    catch (e) { toast(e.message, true); auto.checked = !auto.checked; }
  };
  c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Start with Windows"]),
    el("p", {}, ["Runs Tablet Deck in the background when you log in, so the tablet just works when you plug it in. It uses about 160 MB of memory and almost no CPU."]),
    el("label", { class: "switch" }, [auto, "Start Tablet Deck when I log in"])]));

  const tgt = cfg.media_target || "all";
  const choices = el("div");
  [["all", "🌐", "Whatever is playing", "Spotify, YouTube, videos… whichever Windows says is playing"],
    ["spotify", "🎵", "Spotify only", "Ignores videos and browser tabs; always controls Spotify"]].forEach(([id, ic, t, d]) =>
    choices.appendChild(el("button", { class: "choice" + (tgt === id ? " sel" : ""), onclick: () => { cfg.media_target = id; changed(); drawSettings(); } },
      [el("span", { class: "big" }, [ic]), el("span", {}, [el("b", {}, [t]), el("small", {}, [d])])])));
  c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Media buttons control"]),
    el("p", {}, ["Play / pause, next and previous. You can also hold any media button on the tablet to switch."]), choices]));

  const nums = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push([String(i), String(i)]); return o; };
  c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Default grid size"]),
    el("p", {}, ["For pages that don't set their own. Bigger tablets can fit more."]),
    el("div", { class: "row" }, [
      el("span", {}, ["Columns"]), select(nums(2, 8), String(cfg.cols || 5), v => { cfg.cols = +v; changed(); }),
      el("span", {}, ["Rows"]), select(nums(1, 6), String(cfg.rows || 3), v => { cfg.rows = +v; changed(); }),
    ])]));

  const backups = el("div");
  c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Undo: earlier versions"]),
    el("p", {}, ["Every save keeps a copy of the layout before it (the last 30). Restoring one replaces your current buttons."]), backups]));
  api("/api/backups").then(list => {
    if (!list.length) return backups.appendChild(el("p", {}, ["No earlier versions yet."]));
    list.slice(0, 8).forEach(bk => backups.appendChild(el("div", { class: "row" }, [
      el("span", { style: "flex:1" }, [new Date(bk.time * 1000).toLocaleString()]),
      el("button", { class: "btn small ghost", textContent: "Restore", onclick: async () => {
        if (!confirm("Go back to the layout from " + new Date(bk.time * 1000).toLocaleString() + "?" + (isDirty() ? "\n\nYour unsaved changes will be lost." : ""))) return;
        try { await api("/api/restore", { name: bk.name }); await loadConfig(true); view = { kind: "settings" }; drawAll(); toast("Restored"); }
        catch (e) { toast(e.message, true); }
      } }),
    ])));
  }).catch(() => {});

  const file = el("input", { type: "file", accept: ".json,application/json", style: "display:none" });
  file.onchange = async () => {
    try {
      const data = JSON.parse(await file.files[0].text());
      if (!data || !Array.isArray(data.pages) || !data.pages.length) throw new Error("that file isn't a Tablet Deck layout");
      cfg = data; view = { kind: "page", pageId: cfg.pages[0].id }; selected = null; drawAll();
      toast("Layout loaded. Click Save to send it to the tablet.");
    } catch (e) { toast("Couldn't open it: " + e.message, true); }
    file.value = "";
  };
  c.appendChild(el("div", { class: "card" }, [el("h3", {}, ["Share or back up your layout"]),
    el("p", {}, ["Save all your pages and buttons to a file, or load a layout someone shared with you. Check a shared layout before you use it: buttons can run programs and type text."]),
    el("div", { class: "row" }, [
      el("button", { class: "btn", textContent: "Export layout…", onclick: () => {
        const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" })), download: "tablet-deck-layout.json" });
        document.body.appendChild(a); a.click(); a.remove();
      } }),
      el("button", { class: "btn ghost", textContent: "Import layout…", onclick: () => file.click() }), file,
    ])]));

  c.appendChild(el("p", { class: "sub" }, ["Tablet Deck " + (info.version || "") + " · files in " + (info.folder || "")]));
}

function drawConnectionCard() {
  const box = $("conn");
  if (!box) return;
  box.textContent = "";
  const steps = [];
  let state = "ok", title = "Tablet connected", body = "Everything is working.";
  if (!info.adb) {
    state = "bad"; title = "adb is missing";
    body = "Tablet Deck talks to the tablet over USB with Google's adb tool. Install it, then restart Tablet Deck:";
    steps.push(el("pre", { style: "background:#101216;padding:10px;border-radius:8px" }, ["winget install Google.PlatformTools"]));
  } else if (info.unauthorized && info.unauthorized.length) {
    state = "warn"; title = "Allow USB debugging on the tablet";
    body = "A prompt is waiting on the tablet's screen. Tick “Always allow from this computer” and tap Allow.";
  } else if (!info.tablets || !info.tablets.length) {
    state = "warn"; title = "No tablet plugged in";
    body = "Plug the tablet in with a USB cable. USB debugging must be turned on (see How to use).";
  } else if (!info.app_installed) {
    state = "warn"; title = "The Tablet Deck app isn't on the tablet yet";
    body = "Install it with one click:";
  }
  const showInstall = info.adb && info.tablets && info.tablets.length;
  box.appendChild(el("div", { class: "card" }, [
    el("h3", {}, [(state === "ok" ? "🟢 " : state === "warn" ? "🟡 " : "🔴 ") + title]),
    el("p", {}, [body]), ...steps,
    showInstall ? el("div", { class: "row" }, [el("button", { class: info.app_installed ? "btn ghost small" : "btn primary", textContent: info.app_installed ? "Reinstall the tablet app" : "Install app on tablet", onclick: async e => {
      e.target.disabled = true; e.target.textContent = "Installing…";
      try { await api("/api/install_app", {}); toast("Installed. The app is opening on the tablet."); }
      catch (err) { toast(err.message, true); }
      refreshInfo();
    } })]) : null,
  ]));
}

// ------------------------------------------------------------------ help view

function drawHelp() {
  const c = $("center");
  c.textContent = "";
  const k = t => el("kbd", {}, [t]);
  c.appendChild(el("div", { class: "card help" }, [
    el("h2", {}, ["How to use Tablet Deck"]),
    el("h3", {}, ["Edit your buttons"]),
    el("ol", {}, [
      el("li", {}, ["Pick a page on the left. 🏠 Home is the one the tablet shows first."]),
      el("li", {}, ["Click a button on the tablet picture, or an empty ＋ slot to add one."]),
      el("li", {}, ["On the right, give it a label, an icon and a color, then choose what it does under “When pressed”."]),
      el("li", {}, ["Click ▶ Test on PC to try it. Drag buttons to move them."]),
      el("li", {}, ["Click ", el("b", {}, ["Save to tablet"]), " (or ", k("Ctrl"), " + ", k("S"), "). The tablet updates within a few seconds."]),
    ]),
    el("h3", {}, ["Folders"]),
    el("p", {}, ["Make a new page with “+ New page”, then add a button with the action “Open a page”. Every page gets a Back button."]),
    el("h3", {}, ["Lights"]),
    el("p", {}, ["Under Status light, a button can change color while something is true: your mic is muted, Discord is deafened, music is playing…"]),
    el("h3", {}, ["On the tablet"]),
    el("ul", {}, [
      el("li", {}, ["Tap ✎ at the top right to edit buttons on the tablet itself."]),
      el("li", {}, ["Hold Play / Pause, Previous or Next to choose between “whatever is playing” and “Spotify only”."]),
      el("li", {}, ["A red “Waiting for PC” screen means the cable is out or Tablet Deck isn't running on the PC. Open Tablet Deck from the Start menu."]),
    ]),
    el("p", { class: "sub" }, ["More detail is in instructions.txt in the Tablet Deck folder."]),
  ]));
}

// ------------------------------------------------------------------ start

refreshInfo();
loadConfig().catch(e => {
  $("center").appendChild(el("div", { class: "card" }, [el("h3", {}, ["Can't reach Tablet Deck"]), el("p", {}, [e.message])]));
});
