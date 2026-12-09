// Hidden page that records your voice for the "Fast & accurate (Groq)" speech mode.
// It cuts the recording at each pause and hands every piece to the background, which sends it to Whisper
// while you keep talking. Same method as the SayIt desktop app.
const RATE = 16000, FRAME = 320; // 20 ms frames

let stream = null, ctx = null, node = null, src = null, recorder = null, chunks = [];
let mix = null;                                   // your microphone and the tab's sound, mixed
let tabStream = null, tabSrc = null, playCtx = null; // the tab's sound (meetings, videos)
let cur = null, noise = 0.004, seq = 0, frames = 0, running = false;
let lastEnd = 0; // when the last piece's talking ended (for paragraphs in meeting transcripts)

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== "offscreen") return;
  if (msg.type === "tab-on") { tabOn(msg.tabStreamId).then(() => reply({ ok: true }), (e) => reply({ error: e.message || String(e) })); return true; }
  if (msg.type === "tab-off") { tabOff(true).then(() => reply({ ok: true })); return true; }
  if (msg.type === "start") { start(msg.tabStreamId).then(reply, (e) => reply({ error: e.name === "NotAllowedError" || e.name === "SecurityError" ? "mic-permission" : e.message || String(e) })); return true; }
  if (msg.type === "stop") { stop(false).then(reply); return true; }
  if (msg.type === "cancel") { stop(true).then(reply); return true; }
  if (msg.type === "copy") { // backup way to copy when the page blocks the clipboard
    try { const ta = document.createElement("textarea"); ta.value = msg.text; document.body.appendChild(ta); ta.select(); const ok = document.execCommand("copy"); ta.remove(); reply(ok); } catch { reply(false); }
    return;
  }
});

function wav(list) {
  const n = list.reduce((a, f) => a + f.length, 0);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const f of list) for (let i = 0; i < f.length; i++) { const s = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Uint8Array(buf);
}
function b64(bytes) {
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
const send = (m) => chrome.runtime.sendMessage({ ...m, target: "background" }).catch(() => {});

function onFrame(f) {
  if (!running) return;
  frames++;
  let sum = 0; for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
  const rms = Math.sqrt(sum / f.length);
  const speaking = rms > Math.max(0.012, noise * 3);
  if (!speaking) noise = noise * 0.97 + rms * 0.03;
  if (frames % 5 === 0) send({ type: "level", v: Math.min(1, rms * 8) });

  if (!cur) cur = { frames: [], flags: [], speech: 0, silence: 0, told: false };
  cur.frames.push(f); cur.flags.push(speaking);
  if (speaking) { cur.speech++; cur.silence = 0; } else cur.silence++;
  if (cur.speech < 5) {
    if (cur.frames.length > 20) {
      const drop = cur.frames.length - 20;
      cur.frames.splice(0, drop); cur.flags.splice(0, drop);
      cur.speech = cur.flags.filter(Boolean).length;
    }
    if (cur.speech < 5) return;
  }
  if (!cur.told) { cur.told = true; cur.startAt = Date.now() - 100; send({ type: "speaking" }); }
  const secs = cur.frames.length * FRAME / RATE;
  // Send a piece when you pause. Speech-to-text hears better with whole sentences, so a short
  // pause (0.6 s) only counts after 4 s of talking; before that we wait for a longer pause (1.2 s).
  // With a meeting's sound there is less silence, so send at least every 15 s to keep the text coming.
  if ((cur.silence >= 30 && secs >= 4) || (cur.silence >= 60 && secs >= 1.0) || secs >= (tabStream ? 15 : 28)) cut();
}

function cut() {
  const c = cur; cur = null;
  if (!c || c.speech < 8) return false;
  const keep = c.frames.length - Math.max(0, c.silence - 15);
  const gap = lastEnd && c.startAt ? c.startAt - lastEnd : 0; // silence before this piece, in ms
  lastEnd = Date.now() - c.silence * 20;
  send({ type: "seg", id: ++seq, audio: b64(wav(c.frames.slice(0, keep))), mime: "audio/wav", gap });
  return true;
}

// Your microphone. With the tab's sound on, echo cancellation is on too, so the meeting coming out
// of your speakers isn't heard (and written down) twice.
const micConstraints = (aec) => ({ audio: { echoCancellation: aec, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
async function swapMic(aec) {
  if (!running || !ctx) return;
  let s2;
  try { s2 = await navigator.mediaDevices.getUserMedia(micConstraints(aec)); } catch { return; }
  if (!running || !ctx) { s2.getTracks().forEach((t) => t.stop()); return; }
  const src2 = ctx.createMediaStreamSource(s2);
  src2.connect(mix);
  try { src && src.disconnect(); } catch {}
  const old = stream;
  stream = s2; src = src2;
  if (!(recorder && recorder.stream === old)) old && old.getTracks().forEach((t) => t.stop());
}
async function tabOn(id) {
  if (!running || !ctx) throw new Error("not listening");
  await tabOff(false);
  tabStream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: id } } });
  // Capturing a tab mutes it, so keep playing it to you, at full quality.
  playCtx = new AudioContext();
  playCtx.createMediaStreamSource(tabStream).connect(playCtx.destination);
  tabSrc = ctx.createMediaStreamSource(tabStream);
  tabSrc.connect(mix);
  await swapMic(true);
}
async function tabOff(restoreMic) {
  const had = !!tabStream;
  try { tabSrc && tabSrc.disconnect(); } catch {}
  try { playCtx && (await playCtx.close()); } catch {}
  if (tabStream) tabStream.getTracks().forEach((t) => t.stop());
  tabStream = tabSrc = playCtx = null;
  if (had && restoreMic) await swapMic(false);
}

async function start(tabStreamId) {
  await stop(true);
  stream = await navigator.mediaDevices.getUserMedia(micConstraints(!!tabStreamId)); // no browser noise filter: it cuts off word endings, and Whisper copes with background noise itself
  running = true; cur = null; noise = 0.004; seq = 0; frames = 0; chunks = []; lastEnd = 0;
  // Backup: a plain recording of everything, used only if the live cutting gets no audio.
  try {
    recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32000 } : undefined);
    recorder.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    recorder.start(1000);
  } catch { recorder = null; }
  ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
  if (ctx.state !== "running") { try { await ctx.resume(); } catch {} }
  src = ctx.createMediaStreamSource(stream);
  mix = ctx.createGain();
  src.connect(mix);
  try {
    await ctx.audioWorklet.addModule("recorder-worklet.js");
    node = new AudioWorkletNode(ctx, "recorder");
    node.port.onmessage = (e) => onFrame(e.data);
    mix.connect(node);
  } catch {
    // Older Chrome: fall back to ScriptProcessor
    node = ctx.createScriptProcessor(4096, 1, 1);
    let buf = new Float32Array(0);
    node.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      const all = new Float32Array(buf.length + d.length); all.set(buf); all.set(d, buf.length);
      let i = 0; for (; i + FRAME <= all.length; i += FRAME) onFrame(all.slice(i, i + FRAME));
      buf = all.slice(i);
    };
    mix.connect(node); node.connect(ctx.destination);
  }
  let tab = false, tabError = "";
  if (tabStreamId) { try { await tabOn(tabStreamId); tab = true; } catch (e) { tabError = e.message || String(e); } }
  return { ok: true, tab, tabError };
}

async function stop(cancel) {
  const wasRunning = running;
  running = false;
  let sent = 0;
  if (wasRunning && !cancel && cut()) sent = 1;
  // If live cutting never received audio, send the backup recording as one piece.
  if (wasRunning && !cancel && frames === 0 && seq === 0 && recorder) {
    const blob = await new Promise((res) => { recorder.onstop = () => res(new Blob(chunks, { type: recorder.mimeType || "audio/webm" })); try { recorder.stop(); } catch { res(null); } });
    if (blob && blob.size > 2000) { send({ type: "seg", id: ++seq, audio: b64(new Uint8Array(await blob.arrayBuffer())), mime: blob.type }); }
  }
  try { recorder && recorder.state !== "inactive" && recorder.stop(); } catch {}
  await tabOff(false);
  try { mix && mix.disconnect(); } catch {}
  try { node && node.port && (node.port.onmessage = null); src && src.disconnect(); node && node.disconnect && node.disconnect(); } catch {}
  try { ctx && (await ctx.close()); } catch {}
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (recorder && recorder.stream && recorder.stream !== stream) recorder.stream.getTracks().forEach((t) => t.stop());
  stream = ctx = node = src = recorder = mix = null;
  return { count: seq };
}
