importScripts("shared.js");

// ---------- Toolbar click / Alt+Shift+S ----------
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["glass.js", "content.js"] });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => window.__sayit && window.__sayit.toggle()
    });
  } catch (e) {
    chrome.action.setBadgeBackgroundColor({ color: "#b3261e", tabId: tab.id });
    chrome.action.setBadgeText({ text: "×", tabId: tab.id });
    chrome.action.setTitle({ tabId: tab.id, title: "SayIt can't run on this page (browser pages and the Web Store are locked)." });
    setTimeout(() => chrome.action.setBadgeText({ text: "", tabId: tab.id }), 3000);
  }
});

// ---------- "new version available" check (once a day, GitHub releases) ----------
async function checkUpdate(force) {
  const { lastCheck = 0 } = await chrome.storage.local.get("lastCheck");
  if (!force && Date.now() - lastCheck < 20 * 3600 * 1000) return;
  await chrome.storage.local.set({ lastCheck: Date.now() });
  try {
    const r = await fetch(`https://api.github.com/repos/${SAYIT_REPO}/releases/latest`, { headers: { accept: "application/vnd.github+json" } });
    if (!r.ok) return;
    const rel = await r.json();
    const latest = String(rel.tag_name || "").replace(/^v/, "");
    const mine = chrome.runtime.getManifest().version;
    if (latest && sayitNewer(latest, mine)) {
      await chrome.storage.local.set({ update: { version: latest, url: rel.html_url } });
      chrome.action.setBadgeBackgroundColor({ color: "#1f7a3f" });
      chrome.action.setBadgeText({ text: "new" });
      chrome.action.setTitle({ title: `SayIt: version ${latest} is available. Open SayIt settings to update.` });
    } else {
      await chrome.storage.local.remove("update");
      chrome.action.setBadgeText({ text: "" });
    }
  } catch {}
}
chrome.runtime.onStartup.addListener(() => checkUpdate(false));
chrome.alarms && chrome.alarms.create("sayit-update", { periodInMinutes: 24 * 60 });
chrome.alarms && chrome.alarms.onAlarm.addListener((a) => a.name === "sayit-update" && checkUpdate(false));

chrome.runtime.onInstalled.addListener(async (d) => {
  checkUpdate(true);
  // Move settings from version 0.1
  const old = await chrome.storage.sync.get(["engine"]);
  if (old.engine === "languagetool") await chrome.storage.sync.set({ engine: "free" });
  if (old.engine === "claude") await chrome.storage.sync.set({ engine: "ai", provider: "anthropic" });
  const { apiKey, keys } = await chrome.storage.local.get(["apiKey", "keys"]);
  if (apiKey && !(keys && keys.anthropic)) {
    await chrome.storage.local.set({ keys: { ...(keys || {}), anthropic: apiKey } });
    await chrome.storage.local.remove("apiKey");
  }
  if (d.reason === "install") chrome.runtime.openOptionsPage();
});

// ---------- Messages ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === "polish") {
    const t0 = Date.now();
    polish(msg.text, msg.mode)
      .then((r) => reply({ ...r, ms: Date.now() - t0 }), (err) => reply({ error: String((err && err.message) || err) }));
    return true;
  }
  if (msg && msg.type === "transcribe") {
    const t0 = Date.now();
    transcribe(msg).then((r) => reply({ ...r, ms: Date.now() - t0 }), (err) => reply({ error: String((err && err.message) || err) }));
    return true;
  }
  if (msg && msg.type === "warm") { warm(); }
  // recorder page -> background
  if (msg && msg.target === "background") {
    if (msg.type === "seg") onSegment(msg);
    else if (msg.type === "speaking") toTab({ type: "speaking" });
    else if (msg.type === "level") toTab({ type: "level", v: msg.v });
    return;
  }
  // page -> background
  if (msg && msg.type === "capture-start") { captureStart(_sender, msg.tab).then(reply, (e) => reply({ error: e.message })); return true; }
  if (msg && msg.type === "tab-audio") { tabAudio(msg.on).then(reply, (e) => reply({ error: e.message })); return true; }
  if (msg && msg.type === "glass-sample") { sampleTab(_sender, msg.points, msg.vw).then(reply, () => reply(null)); return true; }
  if (msg && msg.type === "history-save") { historySave(msg.entry).then(() => reply(true), () => reply(false)); return true; }
  if (msg && msg.type === "history-delete") { historyDelete(msg.id).then(() => reply(true), () => reply(false)); return true; }
  if (msg && msg.type === "openHistory") { openHistory(); }
  if (msg && msg.type === "font") { fontB64().then((b64) => reply({ b64 }), () => reply(null)); return true; }
  if (msg && msg.type === "capture-stop") {
    chrome.runtime.sendMessage({ target: "offscreen", type: msg.cancel ? "cancel" : "stop" })
      .then((r) => { if (msg.cancel) cap = null; reply(r || { count: 0 }); }, () => reply({ count: 0 }));
    return true;
  }
  if (msg && msg.type === "capture-end") { cap = null; }
  if (msg && msg.type === "copy") {
    ensureOffscreen().then(() => chrome.runtime.sendMessage({ target: "offscreen", type: "copy", text: msg.text })).then((r) => reply(!!r), () => reply(false));
    return true;
  }
  if (msg && msg.type === "openMicPage") { chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") }); }
  if (msg && msg.type === "openOptions") chrome.runtime.openOptionsPage();
  if (msg && msg.type === "checkUpdate") { checkUpdate(true).then(() => chrome.storage.local.get("update")).then((u) => reply(u.update || null)); return true; }
});

async function getSettings() {
  const sync = await chrome.storage.sync.get(SAYIT_DEFAULTS);
  const { keys } = await chrome.storage.local.get({ keys: {} });
  return { ...sync, keys };
}


function aiConfig(s) {
  const p = SAYIT_PROVIDERS[s.provider];
  const key = (s.keys || {})[s.provider];
  if (!p || !key) return null;
  const url = s.provider === "custom" ? s.customUrl : p.url;
  const model = (s.models || {})[s.provider] || p.model;
  if (!url || !model) return null;
  return { provider: s.provider, url, model, key };
}

// Open the network connection early, so the first real request is quicker.
let warmed = 0;
async function warm() {
  if (Date.now() - warmed < 60000) return;
  warmed = Date.now();
  const s = await getSettings();
  const ai = s.engine === "ai" || s.mode === "rephrase" ? aiConfig(s) : null;
  const url = ai ? ai.url : "https://api.languagetool.org/v2/languages";
  fetch(url, { method: ai ? "OPTIONS" : "GET" }).catch(() => {});
}

async function polish(text, mode) {
  const s = await getSettings();
  mode = mode || s.mode;
  if (mode === "exact") return { text: sayitNoLongDashes(text), changes: 0 };
  const ai = aiConfig(s);
  const ask = (system, t) => callAI(ai, system, t);

  if (mode === "rephrase" || mode === "polish") {
    if (!ai) return { text: sayitNoLongDashes(text), changes: 0, note: (mode === "polish" ? "Polish" : "Rephrase") + " needs an AI key (SayIt settings). Inserted your words." };
    return { ...(await sayitRewrite(ask, mode, s.fillers ? sayitRemoveFillers(text) : text, s)), by: SAYIT_PROVIDERS[ai.provider].name };
  }
  if (s.engine === "ai" && ai) {
    const r = await sayitRewrite(ask, "grammar", text, s);
    return { ...r, rephrased: false, ai: true, by: SAYIT_PROVIDERS[ai.provider].name };
  }
  const r = await languageTool(s.fillers ? sayitRemoveFillers(text) : text, s.lang);
  return { ...r, text: sayitNoLongDashes(r.text) };
}

function withTimeout(ms) {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

async function languageTool(text, lang) {
  const ltLang = sayitLtLang(lang);
  if (!ltLang) return { text, changes: 0 };
  const body = new URLSearchParams({ text, language: ltLang, level: "default" });
  let r;
  try { r = await fetch("https://api.languagetool.org/v2/check", { method: "POST", body, signal: withTimeout(6000) }); }
  catch (e) { throw new Error(e.name === "AbortError" ? "free checker took too long" : "couldn't reach the free checker. Check your internet"); }
  if (r.status === 429) throw new Error("free grammar service is busy, wait a minute");
  if (!r.ok) throw new Error("grammar service error " + r.status);
  const data = await r.json();
  return sayitApplyMatches(text, data.matches);
}

async function callAI(ai, system, text) {
  try { return await callAIRaw(ai, system, text); }
  catch (e) {
    if (e.name === "AbortError") throw new Error("the AI took too long");
    if (e instanceof TypeError) throw new Error("couldn't reach " + (SAYIT_PROVIDERS[ai.provider] || {}).name + ". Check your internet");
    throw e;
  }
}

const NO_TEMPERATURE = new Set();
async function callAIRaw(ai, system, text) {
  try { return await callAIOnce(ai, system, text); }
  catch (e) {
    if (/temperature/i.test(e.message) && !NO_TEMPERATURE.has(ai.model)) { NO_TEMPERATURE.add(ai.model); return callAIOnce(ai, system, text); }
    throw e;
  }
}
async function callAIOnce(ai, system, text) {
  const user = "<dictation>\n" + text + "\n</dictation>";
  const maxTokens = Math.min(8192, 300 + Math.ceil(text.length / 2));
  // Long dictations take the AI longer: 15 s plus 1 s for every 150 characters (at most 2 minutes).
  const ms = Math.min(120000, 15000 + Math.ceil(text.length / 150) * 1000);
  // Newer models (for example claude-opus-5-5) refuse the "temperature" setting. Remember that and leave it out.
  const useTemp = !NO_TEMPERATURE.has(ai.model);
  let r, out;
  if (ai.provider === "anthropic") {
    r = await fetch(ai.url, {
      method: "POST", signal: withTimeout(ms),
      headers: {
        "x-api-key": ai.key, "anthropic-version": "2023-06-01", "content-type": "application/json",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({ model: ai.model, max_tokens: maxTokens, ...(useTemp ? { temperature: 0 } : {}), system, messages: [{ role: "user", content: user }] })
    });
    if (!r.ok) throw new Error(await errText(r));
    const data = await r.json();
    out = (data.content || []).map((c) => c.text || "").join("");
  } else {
    const body = { model: ai.model, messages: [{ role: "system", content: system }, { role: "user", content: user }] };
    const reasoning = /^(gpt-5|o\d)/.test(ai.model);
    if (ai.provider === "openai") body.max_completion_tokens = maxTokens; else body.max_tokens = maxTokens;
    if (!reasoning && useTemp) body.temperature = 0;
    if (/gpt-oss|qwen3|deepseek-r1/i.test(ai.model)) {
      // "Thinking" models: think briefly, and leave room for the answer after the thinking.
      if (ai.provider === "groq") { body.reasoning_effort = "low"; body.include_reasoning = false; }
      body.max_tokens = maxTokens + 1500;
    }
    r = await fetch(ai.url, {
      method: "POST", signal: withTimeout(ms),
      headers: { "authorization": "Bearer " + ai.key, "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(await errText(r));
    const data = await r.json();
    out = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  }
  out = out.replace(/<think>[\s\S]*?<\/think>/g, "").trim()
    .replace(/^<dictation>\s*/, "").replace(/\s*<\/dictation>$/, "")
    .replace(/^"([\s\S]*)"$/, "$1").trim();
  if (!out) throw new Error("empty reply from the AI");
  return out;
}

async function errText(r) {
  if (r.status === 401 || r.status === 403) return "the API key was rejected";
  if (r.status === 429) return "AI limit reached, wait a minute";
  let detail = "";
  try { const j = await r.json(); detail = (j.error && (j.error.message || j.error)) || ""; } catch {}
  return "AI error " + r.status + (detail ? ": " + String(detail).slice(0, 120) : "");
}

// ---------- Whisper: most accurate speech-to-text (Groq or OpenAI key) ----------
const WHISPER = {
  groq: { url: "https://api.groq.com/openai/v1/audio/transcriptions", models: ["whisper-large-v3", "whisper-large-v3-turbo"] }, // the full model hears accents and names better; turbo is the backup
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", models: ["gpt-4o-mini-transcribe", "whisper-1"] }
};

const whisperModel = {}; // remember which model worked, so we don't retry dead ones

async function transcribe({ audio, mime, lang, prompt }) {
  const s = await getSettings();
  const keys = s.keys || {};
  const which = keys.groq ? "groq" : keys.openai ? "openai" : keys.gemini ? "gemini" : null;
  if (!which) throw new Error("Fast speech needs a Groq key (free), an OpenAI key or a Gemini key. Claude can't listen to audio");
  if (which === "gemini" && keys.groq !== "TEST") return transcribeGemini({ audio, mime, lang, prompt }, s);
  if (keys.groq === "TEST") { await new Promise((r) => setTimeout(r, 250)); return { text: "piece " + (audio.length % 97), engine: "test" }; } // automated tests only
  const bin = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
  const type = mime || "audio/webm";
  const blob = new Blob([bin], { type });
  const vocab = (s.vocab || "").split(/[,\n]+/).map((w) => w.trim()).filter(Boolean).join(", ");
  const models = whisperModel[which] ? [whisperModel[which]] : WHISPER[which].models;
  let lastErr;
  for (const model of models) {
    const fd = new FormData();
    fd.append("file", blob, type.includes("wav") ? "speech.wav" : "speech.webm");
    fd.append("model", model);
    fd.append("language", (lang || "en").split("-")[0]);
    fd.append("temperature", "0");
    fd.append("response_format", "json");
    const p = [vocab ? vocab + "." : "", prompt || ""].join(" ").trim().slice(-800);
    if (p) fd.append("prompt", p);
    let r;
    try {
      r = await fetch(WHISPER[which].url, { method: "POST", body: fd, headers: { authorization: "Bearer " + keys[which] }, signal: withTimeout(15000) });
    } catch (e) {
      throw new Error(e.name === "AbortError" ? "speech service took too long" : "couldn't reach the speech service, check your internet");
    }
    if (r.status === 404 || r.status === 400) { lastErr = await errText(r); continue; } // model gone? try the next one
    if (!r.ok) throw new Error(await errText(r));
    whisperModel[which] = model;
    const data = await r.json();
    const text = (data.text || "").trim();
    return { text: sayitCleanSpeech(text, s.vocab), engine: which };
  }
  throw new Error(lastErr || "speech service error");
}

// Gemini can also turn speech into text (slower than Groq, but works with only a Gemini key).
const GEMINI_AUDIO_MODELS = ["gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"];
async function transcribeGemini({ audio, mime, lang, prompt }, s) {
  const vocab = (s.vocab || "").split(/[,\n]+/).map((w) => w.trim()).filter(Boolean);
  const instr = "Transcribe this audio exactly as spoken, word for word" + ((lang || "en").startsWith("en") ? ", in English" : "") +
    ". Add normal punctuation. Output only the words that were said, nothing else. If nobody speaks, output nothing." +
    (vocab.length ? " These names may appear: " + vocab.join(", ") + "." : "") +
    (prompt ? " For context, the speaker just said: \"" + prompt.slice(-200) + "\"" : "");
  const models = whisperModel.gemini ? [whisperModel.gemini] : GEMINI_AUDIO_MODELS;
  let lastErr;
  for (const model of models) {
    let r;
    try {
      r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST", signal: withTimeout(20000),
        headers: { "x-goog-api-key": s.keys.gemini, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: instr }, { inline_data: { mime_type: (mime || "audio/wav").split(";")[0], data: audio } }] }], generationConfig: { temperature: 0 } })
      });
    } catch (e) { throw new Error(e.name === "AbortError" ? "speech service took too long" : "couldn't reach Google Gemini"); }
    if (r.status === 404 || r.status === 400) { lastErr = await errText(r); continue; }
    if (!r.ok) throw new Error(await errText(r));
    whisperModel.gemini = model;
    const data = await r.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.map((p) => p.text || "").join(" ").trim();
    return { text: sayitCleanSpeech(text, s.vocab), engine: "gemini" };
  }
  throw new Error(lastErr || "speech service error");
}

// ---------- Fast & accurate speech: recorder page + Whisper at each pause ----------
// The recorder runs in a hidden extension page, so the microphone permission is asked once for
// SayIt (not once per website), and the audio is cut at your pauses and transcribed while you talk.
let cap = null; // { tabId, frameId, texts: Map(id -> text), pending: Set }

async function ensureOffscreen() {
  if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) return;
  try {
    await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["USER_MEDIA"], justification: "Record your voice while you dictate" });
  } catch (e) { if (!String(e.message).includes("single offscreen")) throw e; }
}
function toTab(m) {
  if (!cap) return;
  chrome.tabs.sendMessage(cap.tabId, { ...m, sayit: true }, { frameId: cap.frameId }).catch(() => {});
}
function promptSoFar() {
  if (!cap) return "";
  return [...cap.texts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join(" ").slice(-300);
}
async function captureStart(sender, wantTab) {
  const s = await getSettings();
  if (!(s.keys && (s.keys.groq || s.keys.openai || s.keys.gemini))) return { error: "no-key" };
  cap = { tabId: sender.tab.id, frameId: sender.frameId || 0, texts: new Map(), lang: s.lang };
  await ensureOffscreen();
  let tabStreamId = null, tabError = "";
  if (wantTab) { try { tabStreamId = await tabStream(cap.tabId); } catch (e) { tabError = tabErrText(e); } }
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "start", tabStreamId });
  if (r && r.error) { cap = null; return r; }
  return { ok: true, tab: !!(r && r.tab), tabError: tabError || (r && r.tabError) || "" };
}

// ---------- the tab's sound (meetings, videos) ----------
// Chrome hands the tab's audio to the hidden recorder page, which mixes it with your microphone
// and keeps playing it to you. Only for the tab you started SayIt in.
function tabStream(tabId) {
  return chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
}
function tabErrText(e) {
  const m = String((e && e.message) || e);
  if (/active stream/i.test(m)) return "another app is already recording this tab";
  if (/invoked|permission/i.test(m)) return "tap the SayIt icon on this tab first";
  return m;
}
async function tabAudio(on) {
  if (!cap) return { error: "not listening" };
  if (!on) { await chrome.runtime.sendMessage({ target: "offscreen", type: "tab-off" }); return { ok: true, tab: false }; }
  let id;
  try { id = await tabStream(cap.tabId); } catch (e) { return { error: tabErrText(e) }; }
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "tab-on", tabStreamId: id });
  return r && r.error ? { error: r.error } : { ok: true, tab: true };
}

// ---------- history: a copy of what you said (only with "Keep a copy of what I say" on) ----------
// Kept on this computer only (chrome.storage.local). Saved while you talk, so nothing is lost.
const HISTORY_MAX = 200;
let historyQ = Promise.resolve();
function historySave(e) {
  if (!e || !e.id) return Promise.resolve();
  historyQ = historyQ.then(async () => {
    const { history = [] } = await chrome.storage.local.get({ history: [] });
    const i = history.findIndex((x) => x.id === e.id);
    const clean = { ...e, said: String(e.said || "").slice(0, 300000), text: String(e.text || "").slice(0, 300000) };
    if (i >= 0) history[i] = { ...history[i], ...clean }; else history.push(clean);
    while (history.length > HISTORY_MAX) history.shift();
    await chrome.storage.local.set({ history });
  }).catch(() => {});
  return historyQ;
}
function historyDelete(id) {
  historyQ = historyQ.then(async () => {
    if (id === "all") return chrome.storage.local.set({ history: [] });
    const { history = [] } = await chrome.storage.local.get({ history: [] });
    await chrome.storage.local.set({ history: history.filter((x) => x.id !== id) });
  }).catch(() => {});
  return historyQ;
}
async function openHistory() {
  const url = chrome.runtime.getURL("history.html");
  const [tab] = await chrome.tabs.query({ url });
  if (tab) { chrome.tabs.update(tab.id, { active: true }); chrome.windows.update(tab.windowId, { focused: true }); }
  else chrome.tabs.create({ url });
}

// ---------- glass: what is behind the listening box ----------
// A small screenshot of the visible tab (allowed because you tapped SayIt on it), read at a few points.
async function sampleTab(sender, points, vw) {
  if (!sender.tab || !sender.tab.active || !Array.isArray(points)) return null;
  const url = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: "jpeg", quality: 40 });
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const S = 4, cw = Math.max(1, Math.ceil(bmp.width / S)), ch = Math.max(1, Math.ceil(bmp.height / S));
  const cv = new OffscreenCanvas(cw, ch), g = cv.getContext("2d");
  g.drawImage(bmp, 0, 0, cw, ch);
  const data = g.getImageData(0, 0, cw, ch).data;
  const k = bmp.width / (vw || bmp.width) / S; // page pixels -> canvas pixels
  const colors = points.slice(0, 40).map(([x, y]) => {
    const px = Math.max(0, Math.min(cw - 1, Math.round(x * k))), py = Math.max(0, Math.min(ch - 1, Math.round(y * k)));
    const o = (py * cw + px) * 4;
    return [data[o], data[o + 1], data[o + 2]];
  });
  return { colors };
}

// ---------- the Allo typeface for the listening box ----------
let fontCache = null;
async function fontB64() {
  if (fontCache) return fontCache;
  const buf = new Uint8Array(await (await fetch(chrome.runtime.getURL("fonts/AlloVariableFriendly.woff2"))).arrayBuffer());
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
  fontCache = btoa(s);
  return fontCache;
}
async function onSegment(m) {
  if (!cap) return;
  const c = cap;
  toTab({ type: "seg-pending", id: m.id });
  try {
    const r = await transcribe({ audio: m.audio, mime: m.mime, lang: c.lang, prompt: promptSoFar() });
    if (cap !== c) return;
    c.texts.set(m.id, r.text);
    toTab({ type: "seg-text", id: m.id, text: r.text, gap: m.gap });
  } catch (e) {
    if (cap !== c) return;
    toTab({ type: "seg-text", id: m.id, text: "", error: e.message });
  }
}
