// The box you speak into: records, cuts at pauses, shows your words, fixes grammar, types it.
const api = window.sayit;
const $ = (id) => document.getElementById(id);
const RATE = 16000, FRAME = 320; // 20 ms frames
const MODES = { exact: "Exact words", grammar: "Fix grammar", polish: "Polish", rephrase: "Rephrase" };
const TEXT_SIZES = ["s", "m", "l", "xl"];
const undoKey = api.platform === "darwin" ? "⌘Z" : "Ctrl+Z";

let settings = {};
let state = "idle"; // idle | listening | working | done
let stream = null, ctx = null, node = null, src = null;
let segs = [];          // { id, status: pending|done|failed, text }
let cur = null;         // piece being recorded
let noise = 0.004, t0 = 0, timer = null, spec = null, specTimer = null, segId = 0, lastError = "", doneTimer = null;
let mix = null;                                  // your microphone and the meeting's sound, mixed
let sysStream = null, sysSrc = null, meetingOn = false, meetingNote = "", meetingBusy = false;
let micAn = null, sysAn = null, srcTimer = null; // how loud each one is, to show you both are heard

// ---------- liquid glass (glass.js) ----------
// The box can't read what is behind it (another app, the desktop), so the ink comes from the theme
// and the tint is dense. On a Mac the system glass is behind the page; elsewhere a solid tint.
if (typeof SayItGlass !== "undefined") {
  SayItGlass.register();
  const st = document.createElement("style"); st.textContent = SayItGlass.CSS; document.head.appendChild(st);
}
function paintGlass() {
  if (typeof SayItGlass === "undefined") return;
  const theme = settings.themeResolved || "dark";
  const v = Number(theme === "dark" ? settings.glassDark : settings.glassLight);
  SayItGlass.apply(document.body, SayItGlass.fallback(theme), Number.isFinite(v) ? v : 1);
  const solid = settings.glassMode !== "native";
  document.body.classList.toggle("solid", solid);
  $("panel").classList.toggle("sg-solid", solid);
  $("panel").classList.toggle("sg-native", !solid);
}

api.getSettings().then((s) => { settings = s; paintStatic(); });
api.on("settings", (s) => { settings = s; paintStatic(); });
api.on("toggle", () => toggle());
api.on("cancel", () => cancel());
api.on("ping", () => api.pong()); // "I'm still alive" (see main.js)

function paintStatic() {
  document.body.classList.remove("dark", "light", "ts-s", "ts-m", "ts-l", "ts-xl");
  document.body.classList.add(settings.themeResolved || "dark", "ts-" + (settings.textSize || "l"));
  if (api.platform === "darwin") document.body.classList.add("mac");
  $("mode").textContent = (MODES[settings.mode] || MODES.grammar) + " ▾";
  paintGlass();
  paintMeeting();
  paintHk();
}
function setTextSize(d) {
  const i = Math.max(0, Math.min(TEXT_SIZES.length - 1, TEXT_SIZES.indexOf(settings.textSize || "l") + d));
  settings.textSize = TEXT_SIZES[i];
  api.setSettings({ textSize: settings.textSize });
  paintStatic();
}

$("done").addEventListener("click", () => (reviewDone ? reviewDone(reviewAfter) : finish()));
$("mine").addEventListener("click", () => reviewDone && reviewDone(reviewBefore));
$("copy").addEventListener("click", async () => {
  const t = reviewDone ? reviewAfter : fullText();
  if (!t) { $("copy").textContent = "Nothing yet"; setTimeout(() => ($("copy").textContent = "Copy"), 1200); return; }
  await api.copy(t);
  $("copy").textContent = "Copied ✓"; setTimeout(() => ($("copy").textContent = "Copy"), 1400);
});
$("cancel").addEventListener("click", () => cancel());
$("close").addEventListener("click", () => cancel());
$("settings").addEventListener("click", () => api.openSettings());
$("history").addEventListener("click", () => api.openHistory());
$("smaller").addEventListener("click", () => setTextSize(-1));
$("bigger").addEventListener("click", () => setTextSize(1));
$("mode").addEventListener("click", () => {
  const order = ["exact", "grammar", "polish", "rephrase"];
  settings.mode = order[(order.indexOf(settings.mode) + 1) % order.length];
  api.setSettings({ mode: settings.mode });
  spec = null; scheduleSpec(); paintStatic();
});
// Meeting sound (Zoom, Google Meet, Teams…): everything the computer plays, mixed with your voice.
function paintMeeting() {
  const on = state === "listening" || state === "working" ? meetingOn : !!settings.meetingAudio;
  $("meeting").classList.toggle("on", on);
}
const LISTEN_MSG = () => meetingNote ? "Listening to you only (see below)" : meetingOn ? "You + meeting" : "Listening…";
// The line under the buttons: the shortcut, or, with meeting sound on, which sounds SayIt hears.
// Each dot lights up green while that sound is coming in.
function paintHk() {
  const hk = $("hk");
  if (meetingOn && state === "listening") {
    if (!hk.querySelector(".src")) {
      hk.textContent = "";
      const mk = (id, label) => { const s = document.createElement("span"); s.className = "src"; s.id = id; s.append(label + " "); s.appendChild(document.createElement("i")); return s; };
      hk.append(mk("srcMe", "🎙 You"), " · ", mk("srcMeet", "🔊 Meeting"), " · Esc to cancel");
      hk.title = "SayIt is writing down both: your microphone and the meeting's sound. A dot lights up when that sound is coming in.";
    }
    return;
  }
  const k = (settings.hotkey || "Alt+Shift+D").replace(/Control/g, "Ctrl").replace(/Command/g, "Cmd");
  hk.textContent = k + " to finish · Esc to cancel";
  hk.title = "";
}
function level(an) {
  if (!an) return 0;
  const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b);
  let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i];
  return Math.sqrt(s / b.length);
}
let quietSince = 0, lastSrcLog = 0;
function watchSources(on) {
  clearInterval(srcTimer); srcTimer = null;
  paintHk();
  if (!on) return;
  quietSince = Date.now();
  srcTimer = setInterval(() => {
    if (state !== "listening" || !meetingOn) return;
    paintHk();
    const me = level(micAn), meet = level(sysAn);
    const a = document.querySelector("#srcMe i"), b = document.querySelector("#srcMeet i");
    if (a) a.classList.toggle("live", me > 0.012);
    if (b) b.classList.toggle("live", meet > 0.004);
    if (meet > 0.004) quietSince = Date.now();
    if (Date.now() - lastSrcLog > 60000) { lastSrcLog = Date.now(); api.log("meeting sound: you " + me.toFixed(3) + ", meeting " + meet.toFixed(3)); }
  }, 150);
}
$("meeting").addEventListener("click", async () => {
  const on = !(state === "listening" ? meetingOn : settings.meetingAudio);
  settings.meetingAudio = on;
  api.setSettings({ meetingAudio: on });
  if (state === "listening") {
    if (on) await startMeeting(); else await stopMeeting(true);
    if (state === "listening") { $("status").textContent = LISTEN_MSG(); paintText(); }
  }
  paintMeeting();
});
for (let i = 0; i < 7; i++) $("meter").appendChild(document.createElement("i"));

// ---------- move (drag the top bar) and resize (drag the corner) ----------
// The app follows the mouse itself (see main.js); here we only say when it starts and ends.
// On Windows we don't "capture" the mouse: a capture that never got released made every
// button in the box stop responding.
let nativeMouse = false;
api.nativeMouse().then((v) => { nativeMouse = !!v; }).catch(() => {});
function dragger(el, onStart, skip) {
  let on = false, pid = null;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (skip && skip(e))) return;
    on = true; pid = e.pointerId;
    if (!nativeMouse) { try { el.setPointerCapture(e.pointerId); } catch {} }
    e.preventDefault();
    onStart();
  });
  const end = () => {
    if (!on) return;
    on = false;
    try { if (pid != null && el.hasPointerCapture(pid)) el.releasePointerCapture(pid); } catch {}
    api.panelGestureEnd();
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  window.addEventListener("pointerup", end);
  window.addEventListener("blur", end);
}
dragger($("top"), () => api.panelMoveStart(), (e) => e.target.closest("button"));

// Windows backup (see winmouse.js): the app tells us about presses it saw, in case the box
// itself didn't get them. If the box did get the click, we ignore the backup.
let lastRealUp = 0;
window.addEventListener("pointerup", () => { lastRealUp = Date.now(); }, true);
window.addEventListener("click", () => { lastRealUp = Date.now(); }, true);
window.__sayitHit = (x, y) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return "";
  if (el.closest("#grip")) return "grip";
  if (el.closest("#top") && !el.closest("button")) return "top";
  return el.closest("button") ? "button" : "";
};
window.__sayitNativeClick = (x, y) => new Promise((resolve) => {
  setTimeout(() => { // give the box's own click a moment to arrive first
    if (Date.now() - lastRealUp < 600) return resolve("");
    const el = document.elementFromPoint(x, y), b = el && el.closest("button, a");
    if (!b || b.disabled || b.hidden) return resolve("");
    b.click();
    resolve(b.id || b.textContent.trim());
  }, 120);
});
dragger($("grip"), () => api.panelResizeStart());

// ---------- UI ----------
function setState(s, msg) {
  state = s;
  document.body.classList.toggle("working", s === "working");
  document.body.classList.toggle("done", s === "done");
  $("done").disabled = s !== "listening";
  $("mode").disabled = s !== "listening";
  $("meeting").disabled = s === "working";
  paintMeeting();
  if (msg) $("status").textContent = msg;
  api.panelState(s);
}
function paintText() {
  const t = $("text");
  const done = joined();
  const pending = segs.some((x) => x.status === "pending") || (cur && cur.speech > 5);
  // Only follow the newest words if you're already at the bottom. If you scrolled up to
  // read something, stay there.
  const atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
  const keep = t.scrollTop;
  t.textContent = done;
  if (pending) { const w = document.createElement("span"); w.className = "wait"; w.textContent = (done ? " " : "") + "…"; t.appendChild(w); }
  if (!done && !pending) { const h = document.createElement("span"); h.className = "hint"; h.textContent = (meetingNote ? meetingNote + " " : "") + "Start speaking. Your words appear here each time you pause."; t.appendChild(h); }
  t.scrollTop = atBottom ? t.scrollHeight : keep;
  api.panelText(done, meetingOn); // kept safe in the app, in case the box ever stops responding
}
let lastMeter = 0;
function paintMeter(level) {
  const now = Date.now();
  if (now - lastMeter < 60) return; // ~16 times a second is plenty
  lastMeter = now;
  const bars = $("meter").children;
  for (let i = 0; i < bars.length; i++) {
    const v = Math.max(3, Math.min(16, level * 240 * (0.6 + 0.4 * Math.sin(Date.now() / 90 + i * 1.7))));
    bars[i].style.height = v + "px";
  }
}

// ---------- audio ----------
function wav(frames) {
  const n = frames.reduce((a, f) => a + f.length, 0);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const f of frames) for (let i = 0; i < f.length; i++) { const s = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return buf;
}

function onFrame(f) {
  if (state !== "listening") return;
  let sum = 0; for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
  const rms = Math.sqrt(sum / f.length);
  paintMeter(rms);
  const speaking = rms > Math.max(0.012, noise * 3);
  if (!speaking) noise = noise * 0.97 + rms * 0.03; // learn the room's background noise

  if (!cur) cur = { frames: [], flags: [], speech: 0, silence: 0 };
  cur.frames.push(f); cur.flags.push(speaking);
  if (speaking) { cur.speech++; cur.silence = 0; cur.lastSpeak = Date.now(); if (!cur.firstSpeak) cur.firstSpeak = cur.lastSpeak; } else cur.silence++;

  const secs = cur.frames.length * FRAME / RATE;
  if (cur.speech < 5) {
    // nothing said yet: keep only the last 0.4 s, so the start of your first word isn't cut off
    if (cur.frames.length > 20) {
      const drop = cur.frames.length - 20;
      cur.frames.splice(0, drop); cur.flags.splice(0, drop);
      cur.speech = cur.flags.filter(Boolean).length;
    }
    if (cur.speech < 5) return;
  }
  // Send a piece when you pause. Speech-to-text hears better with whole sentences, so a short
  // pause (0.6 s) only counts after 4 s of talking; before that we wait for a longer pause (1.2 s).
  // With a meeting's sound there is less silence, so send at least every 15 s to keep the text coming.
  if ((cur.silence >= 30 && secs >= 4) || (cur.silence >= 60 && secs >= 1.0) || secs >= (meetingOn ? 15 : 28)) cutSegment();
  else if (cur.speech === 5) paintText();
}

function cutSegment() {
  const c = cur; cur = null;
  if (!c || c.speech < 8) return; // too short to be words
  const keep = c.frames.length - Math.max(0, c.silence - 15); // trim long trailing silence
  const audio = wav(c.frames.slice(0, keep));
  // In a meeting, a quiet gap of more than 3 s starts a new paragraph, so long transcripts are easy to read.
  const seg = { id: ++segId, status: "pending", text: "", para: meetingOn && lastEnd > 0 && c.firstSpeak - lastEnd > 3000 };
  lastEnd = c.lastSpeak || Date.now();
  segs.push(seg);
  paintText();
  const before = segs.filter((x) => x.status === "done").map((x) => x.text).join(" ").slice(-300);
  api.transcribe(audio, before).then((r) => {
    if (!segs.includes(seg)) return;
    if (r.error) { seg.status = "failed"; lastError = r.error; }
    else { seg.status = "done"; seg.text = r.text; }
    paintText();
    scheduleSpec();
  });
}

// No browser noise filter: it cuts off word endings, and Whisper copes with background noise itself.
// With the meeting's sound on, echo cancellation is on, so what comes out of your speakers isn't
// heard (and written down) twice. Headphones are best.
const micConstraints = (aec) => ({ audio: { echoCancellation: aec, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
async function startMic() {
  meetingNote = "";
  stream = await navigator.mediaDevices.getUserMedia(micConstraints(!!settings.meetingAudio));
  ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
  if (ctx.state !== "running") await ctx.resume();
  await ctx.audioWorklet.addModule("recorder-worklet.js");
  src = ctx.createMediaStreamSource(stream);
  mix = ctx.createGain();
  src.connect(mix);
  micAn = ctx.createAnalyser(); micAn.fftSize = 512; src.connect(micAn);
  node = new AudioWorkletNode(ctx, "recorder");
  node.port.onmessage = (e) => onFrame(e.data);
  mix.connect(node);
  if (settings.meetingAudio) await startMeeting(true);
}
async function swapMic(aec) {
  if (!ctx) return;
  let s2;
  try { s2 = await navigator.mediaDevices.getUserMedia(micConstraints(aec)); } catch { return; }
  if (!ctx) { s2.getTracks().forEach((t) => t.stop()); return; }
  const src2 = ctx.createMediaStreamSource(s2);
  src2.connect(mix);
  if (micAn) src2.connect(micAn);
  try { src && src.disconnect(); } catch {}
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = s2; src = src2;
}
async function startMeeting(fresh) {
  if (!ctx || meetingOn || meetingBusy) return; // one at a time: a double click must not hear the meeting twice
  meetingBusy = true;
  try {
    // Electron answers with the computer's sound (see main.js); the tiny video is never used.
    const s = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: 16, height: 16, frameRate: 1 } });
    if (!ctx) { s.getTracks().forEach((t) => t.stop()); return; }
    const a = s.getAudioTracks();
    if (!a.length) { s.getTracks().forEach((t) => t.stop()); throw new Error("no-audio"); }
    sysStream = s;
    sysSrc = ctx.createMediaStreamSource(new MediaStream(a));
    sysSrc.connect(mix);
    sysAn = ctx.createAnalyser(); sysAn.fftSize = 512; sysSrc.connect(sysAn);
    meetingOn = true; meetingNote = "";
    api.log("meeting sound on (" + (a[0].label || "computer sound") + ")");
    if (!fresh) await swapMic(true);
    watchSources(true);
  } catch (e) {
    meetingOn = false;
    meetingNote = api.platform === "darwin"
      ? "Can't hear the meeting: allow SayIt in System Settings › Privacy & Security › Screen & System Audio Recording, then reopen SayIt."
      : "Can't hear the meeting's sound (" + (e.message || e.name) + "). Still listening to you.";
    api.log("meeting sound failed: " + (e.name || "") + " " + (e.message || ""));
    if (fresh) await swapMic(false);
  } finally { meetingBusy = false; }
}
async function stopMeeting(restoreMic) {
  const had = meetingOn;
  try { sysSrc && sysSrc.disconnect(); } catch {}
  if (sysStream) sysStream.getTracks().forEach((t) => t.stop());
  sysStream = sysSrc = sysAn = null; meetingOn = false;
  watchSources(false);
  if (had) api.log("meeting sound off");
  if (had && restoreMic) await swapMic(false);
}
function stopMic() {
  stopMeeting(false);
  try { node && (node.port.onmessage = null); src && src.disconnect(); mix && mix.disconnect(); } catch {}
  try { ctx && ctx.close(); } catch {}
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = ctx = node = src = mix = micAn = null;
}

// ---------- grammar while you speak ----------
let lastEnd = 0;
function joined() {
  let out = "";
  for (const x of segs) if (x.status === "done" && x.text.trim()) out += (out ? (x.para ? "\n\n" : " ") : "") + x.text.trim();
  return out;
}
const fullText = () => joined().trim();
// Only one fix at a time, and not too often on long talks: every pause used to send the
// whole text again, which used up AI limits ("AI limit reached") on long recordings.
let lastSpecAt = 0;
function scheduleSpec() {
  if (settings.mode === "exact" || state !== "listening") return;
  clearTimeout(specTimer);
  specTimer = setTimeout(() => {
    if (segs.some((x) => x.status === "pending")) return;
    const t = fullText();
    if (!t || (spec && spec.text === t)) return;
    if (spec && !spec.settled) { spec.again = true; return; }         // wait for the one in progress
    const gap = t.length > 1500 ? 15000 : 1500;
    if (Date.now() - lastSpecAt < gap) { specTimer = setTimeout(scheduleSpec, gap - (Date.now() - lastSpecAt)); return; }
    lastSpecAt = Date.now();
    const mine = { text: t };
    mine.p = api.polish(t, settings.mode).finally(() => { mine.settled = true; if (mine.again && spec === mine) scheduleSpec(); });
    spec = mine;
  }, 400);
}

// ---------- flow ----------
function toggle() {
  if (state === "listening") return finish();
  if (state === "working") return;
  start();
}

async function start() {
  clearTimeout(doneTimer);
  if (!settings.hasKey) {
    setState("done", "SayIt needs a speech key: Groq (free, fastest), OpenAI or Gemini. Claude can fix grammar but can't listen. Opening settings…");
    doneTimer = setTimeout(() => { close(); api.openSettings(); }, 4000);
    return;
  }
  segs = []; cur = null; spec = null; noise = 0.004; lastError = ""; lastEnd = 0;
  setState("listening", "Listening…");
  paintText();
  t0 = Date.now();
  clearInterval(timer);
  timer = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    $("time").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }, 250);
  $("time").textContent = "0:00";
  try {
    if (!(await api.micAccess())) throw new Error("not allowed");
    await startMic();
    if (state === "listening") $("status").textContent = LISTEN_MSG();
    paintMeeting();
  } catch (e) {
    stopMic(); clearInterval(timer);
    setState("done", "Microphone blocked. Allow SayIt to use the microphone in your system settings.");
    doneTimer = setTimeout(close, 5000);
  }
}

// ---------- "show the changes" view (Settings → off by default) ----------
let reviewDone = null, reviewBefore = "", reviewAfter = "";
function review(before, after) {
  return new Promise((resolve) => {
    reviewBefore = before; reviewAfter = after;
    reviewDone = (v) => { reviewDone = null; $("mine").hidden = true; $("done").textContent = "Done"; $("mode").hidden = false; resolve(v); };
    setState("working", "Check the changes");
    $("done").disabled = false; $("done").textContent = "Insert"; $("mine").hidden = false; $("mode").hidden = true;
    const t = $("text"); t.textContent = "";
    for (const d of S_diff(before, after)) {
      if (d.t === "same") t.append(d.w + " ");
      else { const s = document.createElement("span"); s.className = d.t === "del" ? "del" : "ins"; s.textContent = d.w; t.append(s, " "); }
    }
  });
}
function S_diff(a, b) {
  const x = String(a || "").split(/\s+/).filter(Boolean), y = String(b || "").split(/\s+/).filter(Boolean);
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const n = x.length, m = y.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = norm(x[i]) === norm(y[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (norm(x[i]) === norm(y[j])) { out.push({ t: x[i] === y[j] ? "same" : "fix", w: y[j] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: "del", w: x[i++] });
    else out.push({ t: "ins", w: y[j++] });
  }
  while (i < n) out.push({ t: "del", w: x[i++] });
  while (j < m) out.push({ t: "ins", w: y[j++] });
  return out;
}

function cancel() {
  if (reviewDone) { reviewDone(null); return; }
  if (state === "idle") return;
  stopMic(); clearInterval(timer); clearTimeout(specTimer);
  segs = []; cur = null;
  close();
}

function close() { clearTimeout(doneTimer); setState("idle"); }

function waitForSegments(ms) {
  return new Promise((res) => {
    const end = Date.now() + ms;
    const check = () => (!segs.some((x) => x.status === "pending") || Date.now() > end ? res() : setTimeout(check, 40));
    check();
  });
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ error: "took too long" }), ms))]);

async function finish() {
  if (state !== "listening") return;
  setState("working", "Finishing…");
  clearInterval(timer);
  cutSegment();      // send the last words you said
  stopMic();
  await waitForSegments(15000);
  let text = fullText();
  if (!text) {
    setState("done", lastError ? "Couldn't hear it: " + lastError : "Didn't catch anything. Try again.");
    doneTimer = setTimeout(close, lastError ? 5000 : 2000);
    return;
  }

  let note = "", didBy = "";
  if (settings.mode !== "exact") {
    $("status").textContent = settings.mode === "rephrase" ? "Rephrasing…" : settings.mode === "polish" ? "Polishing…" : "Fixing grammar…";
    const slow = settings.mode === "rephrase" || settings.mode === "polish";
    const said = text;
    // long talks take the AI longer, so wait longer for them (up to 2 minutes)
    const wait = Math.min(125000, (slow ? 20000 : 8000) + Math.ceil(text.length / 150) * 1000);
    const r = await withTimeout(spec && spec.text === text ? spec.p : api.polish(text, settings.mode), wait);
    if (r && !r.error && r.text) text = r.text;
    else if (r && r.error) note = "grammar fix skipped (" + r.error + ")";
    if (r && r.note) note = r.note;
    if (r && r.by && !r.error) didBy = (settings.mode === "rephrase" ? "Rephrased" : settings.mode === "polish" ? "Polished" : "Fixed") + " by " + r.by + (r.ms ? " in " + (r.ms / 1000).toFixed(1) + " s" : "");
    if (settings.showChanges && !note && text.trim() !== said.trim()) {
      const pick = await review(said, text);
      if (pick === null) { segs = []; close(); return; }
      text = pick;
    }
  }
  if (/[.?!]$/.test(text)) text += " "; // so your next sentence starts cleanly

  $("status").textContent = "Typing…";
  const res = await api.type(text);
  if (res && res.error === "mac-accessibility") {
    setState("done", "Copied. Press ⌘V to paste, and allow SayIt under System Settings › Privacy › Accessibility.");
    doneTimer = setTimeout(close, 7000);
    return;
  }
  const lost = segs.some((x) => x.status === "failed") ? "some words were lost (" + (lastError || "slow connection") + ")" : "";
  const warn = [note, lost].filter(Boolean).join("; ");
  setState("done", warn ? "Inserted, but " + warn : (didBy ? didBy + " · " : "Inserted · ") + undoKey + " to undo");
  doneTimer = setTimeout(() => { if (state === "done") close(); }, warn ? 4000 : didBy ? 2500 : 1200);
}

paintStatic();
setState("idle");
