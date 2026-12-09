// History page: everything SayIt kept (only when "Keep a copy of what I say" is on).
// The same page runs in the Chrome extension and in the desktop app (copied by sync-shared.js).
const $ = (id) => document.getElementById(id);
const desk = typeof window.sayit !== "undefined";

const store = desk ? {
  list: () => window.sayit.historyList(),
  remove: (id) => window.sayit.historyDelete(id),
  getOn: async () => !!(await window.sayit.getSettings()).saveHistory,
  setOn: (v) => window.sayit.setSettings({ saveHistory: v }),
  copy: (t) => window.sayit.copy(t),
  onChange: (fn) => window.sayit.on("history", fn)
} : {
  list: async () => (await chrome.storage.local.get({ history: [] })).history,
  remove: (id) => chrome.runtime.sendMessage({ type: "history-delete", id }),
  getOn: async () => !!(await chrome.storage.sync.get({ saveHistory: false })).saveHistory,
  setOn: (v) => chrome.storage.sync.set({ saveHistory: v }),
  copy: async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } },
  onChange: (fn) => chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.history) fn(); })
};

let flashT;
function flash(msg) { $("saved").textContent = msg; $("saved").classList.add("on"); clearTimeout(flashT); flashT = setTimeout(() => $("saved").classList.remove("on"), 1300); }

function when(e) {
  const d = new Date(e.start || e.id);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const mins = e.end && e.start ? Math.round((e.end - e.start) / 60000) : 0;
  return day + ", " + time + (mins >= 1 ? " · " + mins + " min" : "");
}
const STATUS = { inserted: "", copied: "Copied", cancelled: "Cancelled", listening: "Not finished (saved while you talked)" };

async function render() {
  const on = await store.getOn();
  $("on").checked = on;
  const items = ((await store.list()) || []).slice().sort((a, b) => (b.start || b.id) - (a.start || a.id));
  const list = $("list"); list.textContent = "";
  if (!items.length) {
    const p = document.createElement("p"); p.className = "empty";
    p.textContent = on ? "Nothing saved yet. Your next dictation or meeting will appear here." : "Saving is off. Switch on “Keep a copy of what I say” above, and SayIt will keep everything you say here.";
    list.appendChild(p);
    return;
  }
  for (const e of items) {
    const text = e.text || e.said || "";
    if (!text) continue;
    const card = document.createElement("div"); card.className = "item";
    const meta = document.createElement("div"); meta.className = "meta";
    meta.append(when(e));
    const kind = document.createElement("span"); kind.className = "tag" + (e.kind === "meeting" ? " meeting" : ""); kind.textContent = e.kind === "meeting" ? "Meeting" : "Dictation";
    meta.append(kind);
    if (STATUS[e.status]) { const s = document.createElement("span"); s.className = "tag warn"; s.textContent = STATUS[e.status]; meta.append(s); }
    const grow = document.createElement("span"); grow.className = "grow"; meta.append(grow);
    const copy = document.createElement("button"); copy.textContent = "Copy";
    copy.onclick = async () => { await store.copy(text); flash("Copied ✓"); };
    const del = document.createElement("button"); del.className = "danger"; del.textContent = "Delete";
    del.onclick = async () => { await store.remove(e.id); render(); };
    meta.append(copy, del);
    const t = document.createElement("div"); t.className = "text"; t.textContent = text;
    card.append(meta, t);
    if (text.length > 400 || text.split("\n").length > 6) {
      const more = document.createElement("button"); more.className = "more"; more.textContent = "Show all";
      more.onclick = () => { card.classList.toggle("open"); more.textContent = card.classList.contains("open") ? "Show less" : "Show all"; };
      card.append(more);
    }
    list.appendChild(card);
  }
}

$("on").addEventListener("change", async () => { await store.setOn($("on").checked); flash($("on").checked ? "Saving is on ✓" : "Saving is off"); render(); });
$("clear").addEventListener("click", async () => {
  if (!confirm("Delete everything in SayIt's history? This can't be undone.")) return;
  await store.remove("all"); render(); flash("Deleted");
});
store.onChange(() => render());
render();
