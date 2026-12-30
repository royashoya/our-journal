// Roy & Ciku — the journal reader.
// Everything in data/ is encrypted; nothing here can read it without the key
// that comes from the passcode.

const $ = id => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = ms => new Promise(r => setTimeout(r, reduced ? 0 : ms));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pad = n => String(n).padStart(2, "0");
const buzz = pattern => { try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) {} };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const KINDS = { letter: "Letter", moment: "Moment", note: "Note", prayer: "Prayer", gratitude: "Gratitude", memory: "Memory",
                video: "Video", pdf: "PDF", page: "Page", voice: "Voice note" };
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const parse = date => { const [y, m, d] = date.split("-").map(Number); return { y, m, d, wd: WEEKDAYS[new Date(y, m - 1, d).getDay()] }; };
const longDate = date => { const p = parse(date); return `${p.wd} ${p.d} ${MONTHS[p.m - 1]} ${p.y}`; };
// An entry may carry an opening time ("07:00"); without one it opens at the start of its day. Read on the phone's own clock, each time it is asked.
const stamp = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}T${pad(n.getHours())}:${pad(n.getMinutes())}`; };
const opensAt = e => `${e.date}T${e.time || "00:00"}`;
// With the gatekeeper, it says what is sealed and the phone's clock has no say.
const isSealed = e => store.remote ? !!e.sealed : opensAt(e) > stamp();
const hour12 = t => { const [h, m] = t.split(":").map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "am" : "pm"}`; };
const atTime = e => e.time ? ` at ${hour12(e.time)}` : "";
let opening = 0;
const kindLabel = e => KINDS[e.kind] || "Entry";

/* ===================== Storage: fetch, decrypt, remember the key ===================== */
const store = (() => {
  const KEY = "journal.key.v1";
  let meta, key, index, api = "", write = "", asked = 0, viaWriter = null, proof = "";
  const READ = "journal.read.v1";
  const cache = new Map();
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const text = buf => new TextDecoder().decode(buf);

  const unseal = buf => crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12));
  const ask = async path => {
    const r = await fetch(api + path, { cache: "no-store" });
    if (!r.ok) throw new Error("missing " + path);
    return r.json();
  };
  async function open(name) {
    // The gatekeeper answers with a short-lived link to the locked file, or refuses.
    let r;
    if (!api) r = await fetch("data/" + name);
    else try { r = await fetch((await ask("/file/" + name)).url); }
    catch (e) { if (!viaWriter) throw e; r = await fetch(await viaWriter(name)); }      // the writer may read what is still sealed
    if (!r.ok) throw new Error("missing " + name);
    return unseal(await r.arrayBuffer());
  }
  async function load() {
    if (!api) { index = JSON.parse(text(await open("index.sealed?b=" + meta.build))); return; }
    asked = Date.now();
    const got = await ask("/index");
    index = { entries: await Promise.all(got.entries.map(async e =>
      e.sealed ? e : { ...e, ...JSON.parse(text(await unseal(b64(e.meta).buffer))) })) };
  }
  async function useKey(raw) {
    key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    // What this phone shows the gatekeeper to prove it holds the passcode, without sending the key.
    const label = new TextEncoder().encode("journal-read"), both = new Uint8Array(raw.byteLength + label.length);
    both.set(new Uint8Array(raw.buffer || raw)); both.set(label, raw.byteLength);
    proof = toB64(await crypto.subtle.digest("SHA-256", both));
    if (api) await unseal(b64(meta.check).buffer);      // fails here on a wrong passcode
    await load();                                       // and without the gatekeeper, here
  }
  // A fetch that failed is forgotten, so the next visit tries again instead of staying blank.
  const once = (name, make) => {
    if (!cache.has(name)) { const p = make(); cache.set(name, p); p.catch(() => cache.delete(name)); }
    return cache.get(name);
  };

  return {
    async init() {
      // config.json names the gatekeeper. Without one, the entries are the files served beside the pages.
      try {
        const cfg = await (await fetch("config.json", { cache: "no-cache" })).json();
        api = (cfg.api || "").replace(/\/$/, ""); write = (cfg.write || "").replace(/\/$/, "");
      } catch (e) {}
      meta = api ? await ask("/meta") : await (await fetch("data/meta.json", { cache: "no-cache" })).json();
    },
    get remote() { return !!api; },
    get write() { return api ? write : ""; },          // where the writer's side lives, if there is one
    refresh: () => load(),
    unseal: buf => unseal(buf),
    // Tells the gatekeeper an entry was opened, or its last page reached. Once per phone is enough: it keeps the first.
    // A phone signed in as a writer says so through the writer's side instead, which keeps the read by name
    // and ignores a writer opening their own entry.
    async read(id, done, token) {
      if (!api || !proof) return;
      const mark = id + (done ? ":end" : "") + (token ? ":" + token.slice(0, 6) : ""); let seen = [];
      try { seen = JSON.parse(localStorage.getItem(READ) || "[]"); } catch (e) {}
      if (seen.includes(mark)) return;
      try {
        const r = token
          ? await fetch(write + "/read", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ id, ...(done ? { done: true } : {}) }) })
          : await fetch(api + "/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, proof, ...(done ? { done: true } : {}) }) });
        if (r.ok) localStorage.setItem(READ, JSON.stringify([...seen, mark].slice(-400)));
      } catch (e) {}
    },
    setWriter(fn) { viaWriter = fn; },
    // Locks bytes the way the reader unlocks them: 12 bytes of iv, then the rest.
    async seal(bytes) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
      const out = new Uint8Array(12 + data.length); out.set(iv); out.set(data, 12);
      return out;
    },
    // For a preview: bytes that are still only on this phone, under the name they will have.
    hold(name, bytes) { cache.delete("url:" + name); cache.set(name, Promise.resolve(bytes)); },
    // Ask the gatekeeper again once a sealed entry's moment has come, at most every 15 seconds.
    async due() {
      if (!api || Date.now() - asked < 15000 || !index.entries.some(e => e.sealed && e.opens <= Date.now())) return false;
      try { await load(); return true; } catch (e) { return false; }
    },
    async resume() {
      try { const saved = localStorage.getItem(KEY); if (!saved) return false; await useKey(b64(saved)); return true; }
      catch (e) { return false; }
    },
    async unlock(code) {
      const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(code.trim().toLowerCase()), "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: b64(meta.salt), iterations: meta.iter, hash: "SHA-256" }, material, 256);
      await useKey(bits);
      try { localStorage.setItem(KEY, toB64(bits)); } catch (e) {}      // so she is asked once per phone
    },
    lock() { try { localStorage.removeItem(KEY); } catch (e) {} location.hash = ""; location.reload(); },
    get entries() { return index.entries; },
    find(id) { return index.entries.find(e => e.id === id); },
    entry(e) { return once(e.file, async () => JSON.parse(text(await open(e.file)))); },
    bytes(media) { return once(media.file, () => open(media.file)); },
    url(media) { return once("url:" + media.file, async () => URL.createObjectURL(new Blob([await this.bytes(media)], { type: media.mime }))); }
  };
})();

/* ===================== Screens and routing ===================== */
const SCREENS = ["gate", "home", "list", "entry", "cover", "letter", "write"];
const WRITER = "journal.writer.v1";
const WHO = "journal.who.v1", PEOPLE = { roy: "Roy", ciku: "Ciku" };
const writerToken = () => { try { return localStorage.getItem(WRITER) || ""; } catch (e) { return ""; } };
// Which of the two is signed in on this phone, and the name of the other one.
const writerWho = () => { try { return localStorage.getItem(WHO) === "ciku" ? "ciku" : "roy"; } catch (e) { return "roy"; } };
const signOut = () => { try { localStorage.removeItem(WRITER); localStorage.removeItem(WHO); } catch (e) {} };
// Who an entry is from, and the mark it carries. Entries from before there were two writers are Roy's.
const MARK = { roy: "ロイ", ciku: "シク" };
const authorOf = e => e.by === "ciku" ? "ciku" : "roy";
const byMark = e => `<i class="by" role="img" aria-label="From ${PEOPLE[authorOf(e)]}.">${MARK[authorOf(e)]}</i>`;
// What has been opened on this phone. The first time, everything already open counts as opened,
// so the journal does not greet anyone with a page of old entries marked new.
const SEEN = "journal.seen.v1";
const seen = (() => {
  let set = null;
  const save = () => { try { localStorage.setItem(SEEN, JSON.stringify([...set].slice(-2000))); } catch (e) {} };
  const load = () => {
    if (set) return set;
    try { const raw = localStorage.getItem(SEEN); if (raw) set = new Set(JSON.parse(raw)); } catch (e) {}
    if (!set) { set = new Set(store.entries.filter(e => !isSealed(e)).map(e => e.id)); save(); }
    return set;
  };
  return { has: id => load().has(id), add(id) { if (!load().has(id)) { set.add(id); save(); } } };
})();
// New: open, not yet opened on this phone, and not this phone's own writer's entry.
function isNew(e) {
  if (isSealed(e)) return false;
  if (writerToken() && authorOf(e) === writerWho()) { seen.add(e.id); return false; }
  return !seen.has(e.id);
}
// A signed-in phone's reading is logged by name, and not at all for its own entries: the writer's side decides.
function noteRead(id, done) { if (!id) return; seen.add(id); store.read(id, done, writerToken()); }
function show(id) {
  for (const s of SCREENS) $(s).hidden = s !== id;
  const el = $(id);
  el.classList.remove("out", "lift", "in"); void el.offsetWidth; el.classList.add("in");
  $("tabs").hidden = !(id === "home" || id === "list" || id === "write");
  $("tabWrite").hidden = !(store.write && writerToken());
  $("tabWrite").classList.toggle("on", id === "write");
  $("tabHome").classList.toggle("on", id === "home");
  $("tabList").classList.toggle("on", id === "list");
  window.scrollTo(0, 0);
}

// A phone can be holding an older copy of these pages: a page left open never reloads itself, and an
// older copy cannot show a kind of entry made after it. So, at most once a minute, the page asks which
// version is live and loads it if it is not this one. Never while writing, where a reload could lose words.
const BUILD = new URL(import.meta.url).searchParams.get("v") || "";
let versionAsked = 0;
async function newer() {
  if (!BUILD || Date.now() - versionAsked < 60000 || /^#\/write/.test(location.hash)) return false;
  versionAsked = Date.now();
  try {
    const html = await (await fetch("index.html?c=" + Date.now(), { cache: "no-store" })).text();
    const live = (html.match(/app\.js\?v=([a-f0-9]+)/) || [])[1];
    if (!live || live === BUILD || sessionStorage.getItem("journal.loaded") === live) return false;      // tried once already: do not go round
    sessionStorage.setItem("journal.loaded", live);
    location.replace(location.pathname + "?v=" + live + location.hash);
    return true;
  } catch (e) { return false; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && $("cover").hidden && $("letter").hidden) newer(); });

async function route() {
  if (await newer()) return;
  await store.due();
  letter.leave();
  document.body.style.overflow = "";
  const [a, b, c] = location.hash.replace(/^#\/?/, "").split("/");
  if (a === "e" && b) return showEntry(b);
  if (a === "entries") return showList();
  if (a === "write" || a === "writer") {
    if (!store.write) { location.hash = "#/"; return; }
    return (await import("./write.js" + new URL(import.meta.url).search)).open(a, writing, b, c);      // same fingerprint as this file
  }
  const ym = a === "m" && /^\d{4}-\d{2}$/.test(b || "") ? b.split("-").map(Number) : [now.getFullYear(), now.getMonth() + 1];
  showHome(ym[0], ym[1]);
}

function row(e) {
  const p = parse(e.date), sealed = isSealed(e), fresh = isNew(e);
  return `<a class="row${fresh ? " unread" : ""}" href="#/e/${e.id}"><span class="n">${p.d}</span><span class="t">` +
    `<b>${sealed ? "A sealed entry" : esc(e.title)}</b>` +
    `<span>${byMark(e)}${fresh ? `<em class="new">New</em>` : ""}${sealed ? `Opens ${p.wd} ${p.d} ${MONTHS[p.m - 1]}${atTime(e)}` : `${kindLabel(e)} · ${p.wd}`}</span></span>` +
    `<span class="go" aria-hidden="true">→</span></a>`;
}
const entryCount = n => n === 0 ? "No entries yet" : n === 1 ? "1 entry" : `${n} entries`;

/* ---------- Calendar ---------- */
function showHome(y, m) {
  const ym = `${y}-${pad(m)}`;
  const inMonth = store.entries.filter(e => e.date.startsWith(ym));
  const byDay = {};
  for (const e of inMonth) (byDay[+e.date.slice(8)] ||= []).push(e);
  const days = new Date(y, m, 0).getDate(), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;   // weeks start on Monday
  const prev = m === 1 ? [y - 1, 12] : [y, m - 1], next = m === 12 ? [y + 1, 1] : [y, m + 1];
  let cells = "", n = 0;
  const blank = () => `<span class="day" style="--n:${n++}" aria-hidden="true"></span>`;
  for (let i = 0; i < lead; i++) cells += blank();
  for (let d = 1; d <= days; d++) {
    const list = byDay[d], date = `${ym}-${pad(d)}`;
    const fresh = !!list && list.some(isNew);
    const cls = "day" + (list ? " has" : "") + (list && list.every(isSealed) ? " sealed" : "") + (fresh ? " unread" : "") + (date === today ? " today" : "");
    if (!list) { cells += `<span class="${cls}" style="--n:${n++}"${date === today ? ' aria-label="Today, ' + d + '"' : ""}>${d}<i></i></span>`; continue; }
    const label = `${d} ${MONTHS[m - 1]}${date === today ? ", today" : ""}${fresh ? ", new" : ""}: ${list.every(isSealed) ? "a sealed entry" : list.map(e => e.title).join("; ")}`;
    cells += `<a class="${cls}" style="--n:${n++}" href="#/e/${(list.find(isNew) || list[0]).id}" aria-label="${esc(label)}">${d}<i></i></a>`;
  }
  while (n % 7) cells += blank();
  const sealedCount = inMonth.filter(isSealed).length, newCount = inMonth.filter(isNew).length;
  $("home").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${pad(m)}</div>
      <p class="eyebrow">Roy &amp; Ciku</p>
      <h1>${MONTHS[m - 1]}</h1>
      <p class="status">${entryCount(inMonth.length)}${sealedCount ? `, ${sealedCount} sealed` : ""}${newCount ? `, ${newCount} new` : ""}</p>
    </div>
    <div class="monthnav">
      <a href="#/m/${prev[0]}-${pad(prev[1])}"><b aria-hidden="true">‹</b>${MONTHS[prev[1] - 1]}</a>
      <a href="#/m/${next[0]}-${pad(next[1])}">${MONTHS[next[1] - 1]}<b aria-hidden="true">›</b></a>
    </div>
    <div class="gs cal">
      <div class="gutter-label" aria-hidden="true">${y}</div>
      <div class="col">
        <div class="dow" aria-hidden="true">${["M", "T", "W", "T", "F", "S", "S"].map(d => `<span>${d}</span>`).join("")}</div>
        <div class="days">${cells}</div>
      </div>
    </div>
    <div class="gs">
      <div class="gutter-label" aria-hidden="true">This month</div>
      <div class="col">${inMonth.length
        ? `<div class="rows">${[...inMonth].reverse().map(row).join("")}</div>`
        : `<p class="empty">Nothing written this month.</p>`}</div>
    </div>`;
  show("home");
}

/* ---------- All entries ---------- */
function showList() {
  const all = [...store.entries].reverse();
  const groups = new Map();
  for (const e of all) { const k = e.date.slice(0, 7); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  let body = "";
  for (const [k, list] of groups) {
    const [y, m] = k.split("-").map(Number);
    body += `<div class="gs"><div class="gutter-label" aria-hidden="true">${y}</div><div class="col">` +
      `<h2 class="month-h">${MONTHS[m - 1]}</h2><div class="rows">${list.map(row).join("")}</div></div></div>`;
  }
  const first = store.entries[0];
  $("list").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${pad(all.length)}</div>
      <p class="eyebrow">Roy &amp; Ciku</p>
      <h1>Entries</h1>
      <p class="status">${first ? `Since ${parse(first.date).d} ${MONTHS[parse(first.date).m - 1]} ${parse(first.date).y}` : "Nothing written yet"}</p>
    </div>
    ${body || `<div class="gs"><div class="gutter-label"></div><div class="col"><p class="empty">Nothing written yet.</p></div></div>`}
    <div class="gs">
      <div class="gutter-label" aria-hidden="true">This phone</div>
      <div class="col">
        <p class="empty">To keep the journal on this phone, open the browser's Share menu and choose Add to Home Screen.</p>
        <button class="act" id="lock" type="button"><span>Lock this phone</span><span aria-hidden="true">→</span></button>
        <p class="empty">Locking asks for the passcode again next time.</p>
        ${!store.write ? "" : writerToken()
          ? `<button class="act" id="writerOut" type="button"><span>Sign out as writer</span><span aria-hidden="true">→</span></button>`
          : `<a class="act" href="#/writer"><span>Writer sign-in</span><span aria-hidden="true">→</span></a>`}
      </div>
    </div>`;
  $("lock").onclick = () => store.lock();
  if ($("writerOut")) $("writerOut").onclick = () => { signOut(); showList(); };
  show("list");
}

/* ---------- One entry ---------- */
// Each word gets its own moment; `t.v` is the running clock in milliseconds.
function words(text, t, step) {
  return String(text).split(" ").map(w => {
    const h = `<span class="w" style="animation-delay:${t.v}ms">${esc(w)}</span>`;
    t.v += step;
    return h;
  }).join(" ");
}
const waiting = label => `<div class="waiting"><span>${label}</span></div>`;

function blockHTML(b, i) {
  const t = { v: 150 }, cap = b.caption ? `<p class="cap">${esc(b.caption)}</p>` : "";
  switch (b.type) {
    case "text": return `<div class="blk text">${b.paras.map(p => { const h = `<p>${words(p, t, 55)}</p>`; t.v += 220; return h; }).join("")}</div>`;
    case "lines": return `<div class="blk lines">${b.lines.map((l, k) => { t.v = 200 + k * 900; return `<p>${words(l, t, 110)}</p>`; }).join("")}</div>`;
    case "heading": return `<div class="blk heading"><h2>${words(b.text, t, 90)}</h2></div>`;
    case "quote": return `<div class="blk quote"><blockquote>${words(b.text, t, 65)}</blockquote>${b.ref ? `<cite>${esc(b.ref)}</cite>` : ""}</div>`;
    case "sign": return `<div class="blk sign">${esc(b.text)}</div>`;
    case "photo": case "photos": case "video": return `<div class="blk media" data-i="${i}">${waiting("Unwrapping…")}${cap}</div>`;
    case "audio": return `<div class="blk" data-i="${i}">${waiting("Unwrapping…")}</div>`;
    case "pdf": return `<div class="blk pdf" data-i="${i}">${waiting("Opening the pages…")}</div>`;
    case "html": return `<div class="blk html" data-i="${i}">${waiting("Opening the page…")}</div>`;
    case "embed": {
      // Someone else's reel or post, played by Instagram's own player. Nothing of it is copied here,
      // and Instagram is not told which page it is shown on.
      if (!/^https:\/\/www\.instagram\.com\/(reel|p)\/[\w-]+\/$/.test(b.url || "")) return "";
      return `<div class="blk media embed"><iframe src="${b.url}embed/" title="A reel on Instagram${b.by ? " by " + esc(b.by) : ""}" loading="lazy" referrerpolicy="no-referrer" ` +
        `sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation" allowfullscreen></iframe>` +
        `<p class="cap">${b.by ? "A reel by " + esc(b.by) + " on Instagram. " : ""}It plays from Instagram.</p>` +
        `<a class="cta" href="${b.url}" target="_blank" rel="noopener noreferrer"><span>Watch on Instagram</span><span aria-hidden="true">↗</span></a></div>`;
    }
    default: return "";
  }
}

const clock = s => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
async function pdfLib() {
  if (!window.pdfjsLib) await new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "vendor/pdf.min.js"; s.onload = ok; s.onerror = no;
    document.head.appendChild(s);
  });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  return window.pdfjsLib;
}

async function fill(el, b, title) {
  const box = el.querySelector(".waiting");
  try {
    if (b.type === "photo") {
      const img = new Image(); img.alt = b.caption || ""; img.src = await store.url(b);
      await img.decode().catch(() => {});
      box.replaceWith(img);
    } else if (b.type === "photos") {
      const wrap = document.createElement("div"), n = b.items.length, love = b.motion === "romantic";
      // A gallery marked romantic: each photo settles in softly and drifts, hearts rise as it arrives,
      // the count is a row of hearts, and a tap on a photo sends hearts out from the finger.
      wrap.innerHTML = love
        ? `<div class="shots love"></div><p class="cap beats" role="img" aria-label="Photo 1 of ${n}">${`<svg viewBox="0 0 24 24" aria-hidden="true">${HEART}</svg>`.repeat(n)}</p>`
        : `<div class="shots"></div><p class="cap">1 of ${n}</p>`;
      const shots = wrap.firstChild, count = wrap.lastChild;
      for (const item of b.items) {
        const img = new Image(); img.alt = ""; img.src = await store.url(item);
        if (!love) { shots.appendChild(img); continue; }
        const shot = document.createElement("span"); shot.className = "shot"; shot.appendChild(img); shots.appendChild(shot);
      }
      const at = () => Math.max(0, Math.min(n - 1, Math.round(shots.scrollLeft / shots.clientWidth)));
      if (!love) shots.onscroll = () => count.textContent = `${at() + 1} of ${n}`;
      else {
        let cur = -1;
        const land = (k, quietly) => {
          if (k === cur) return;
          cur = k;
          [...shots.children].forEach((s, j) => s.classList.toggle("on", j === k));
          [...count.children].forEach((s, j) => { s.classList.toggle("past", j < k); s.classList.toggle("on", j === k); });
          count.setAttribute("aria-label", `Photo ${k + 1} of ${n}`);
          if (quietly) return;
          hearts(k === n - 1 ? 14 : 6);
          const r = count.children[k].getBoundingClientRect();
          pop(r.left + r.width / 2, r.top + r.height / 2, 4, 22);
        };
        shots.onscroll = () => land(at());
        shots.onclick = ev => { pop(ev.clientX, ev.clientY, 9, 70); buzz(15); };
        land(0, true);
      }
      box.replaceWith(wrap);
    } else if (b.type === "video") {
      const v = document.createElement("video");
      v.playsInline = true; v.preload = "metadata"; v.src = await store.url(b);
      if (b.loop) { v.muted = true; v.loop = true; v.autoplay = true; } else v.controls = true;
      box.replaceWith(v);
    } else if (b.type === "audio") {
      const a = new Audio(await store.url(b));
      const wrap = document.createElement("div");
      wrap.innerHTML = `<div class="audio"><button type="button">Play</button><div class="bar"><i></i></div><time>0:00</time></div>` +
        (b.title ? `<p class="cap">${esc(b.title)}</p>` : "");
      const btn = wrap.querySelector("button"), bar = wrap.querySelector("i"), time = wrap.querySelector("time");
      btn.onclick = () => a.paused ? a.play() : a.pause();
      a.onplay = () => btn.textContent = "Pause";
      a.onpause = () => btn.textContent = "Play";
      a.onended = () => { btn.textContent = "Play"; bar.style.transform = "scaleX(0)"; };
      a.ontimeupdate = () => { bar.style.transform = `scaleX(${a.duration ? a.currentTime / a.duration : 0})`; time.textContent = clock(a.currentTime); };
      a.onloadedmetadata = () => time.textContent = clock(a.duration || 0);
      leaving.push(() => a.pause());
      box.replaceWith(wrap);
    } else if (b.type === "pdf") {
      const lib = await pdfLib(), buf = await store.bytes(b);
      const doc = await lib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
      const wrap = document.createElement("div");
      box.replaceWith(wrap);
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n), base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: wrap.clientWidth * Math.min(devicePixelRatio || 1, 2) / base.width });
        const canvas = document.createElement("canvas");
        canvas.width = vp.width; canvas.height = vp.height;
        canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", `Page ${n} of ${doc.numPages}`);
        wrap.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
        wrap.insertAdjacentHTML("beforeend", `<p class="cap">Page ${n} of ${doc.numPages}</p>`);
      }
    } else if (b.type === "html") {
      const html = new TextDecoder().decode(await store.bytes(b));
      const wrap = document.createElement("div");
      wrap.innerHTML = `<button class="act" type="button"><span>Open full screen</span><span aria-hidden="true">↗</span></button>` +
        `<iframe sandbox="allow-scripts allow-popups" title="${esc(title)}"></iframe>`;   // sealed off: it cannot read the journal or its key
      wrap.querySelector("iframe").srcdoc = html;
      const btn = wrap.querySelector("button");
      btn.onclick = () => {
        const full = el.classList.toggle("full");
        btn.firstChild.textContent = full ? "Close full screen" : "Open full screen";
        btn.lastChild.textContent = full ? "×" : "↗";
        document.body.style.overflow = full ? "hidden" : "";
      };
      box.replaceWith(...wrap.childNodes);
    }
  } catch (e) {
    box.innerHTML = "<span>This part could not be opened.</span>";
  }
}

let leaving = [];      // things to stop when the reader walks away from an entry
async function showEntry(id) {
  const meta = store.find(id);
  if (!meta) { location.hash = "#/"; return; }
  const p = parse(meta.date), back = `<div class="ebar"><a class="backrow" href="#/m/${meta.date.slice(0, 7)}"><b aria-hidden="true">‹</b>${MONTHS[p.m - 1]}</a></div>`;
  const head = (kind, title) => `<div class="ehead"><div class="ghost-day" aria-hidden="true">${pad(p.d)}</div>` +
    `<p class="eyebrow">${kind}</p><p class="date">${longDate(meta.date)} · from ${PEOPLE[authorOf(meta)]}</p><h1>${title}</h1></div>`;
  const all = store.entries, at = all.indexOf(meta), older = all[at - 1], later = all[at + 1];
  const link = (e, word) => e ? `<a class="${word.toLowerCase()}" href="#/e/${e.id}">${word}<b>${isSealed(e) ? "A sealed entry" : esc(e.title)}</b></a>` : "";
  const nav = `<div class="enav">${link(older, "Earlier")}${link(later, "Later")}</div>`;

  clearInterval(opening);
  if (isSealed(meta)) {
    $("entry").innerHTML = back + head("Sealed", "A sealed entry") +
      `<p class="sealed-note">This one is waiting for its day.<span>It opens on ${longDate(meta.date)}${atTime(meta)}.</span></p>` + nav;
    // Open it by itself when its moment comes, if she is still on this page.
    const here = location.hash;
    opening = setInterval(async () => {
      if (location.hash !== here) return clearInterval(opening);
      await store.due();
      const fresh = store.find(id);
      if (fresh && !isSealed(fresh)) { clearInterval(opening); showEntry(id); }
    }, 5000);
    return show("entry");
  }
  let e;
  try { e = await store.entry(meta); }
  catch (err) {            // the entry did not arrive: say so, where the screen used to stay empty
    $("entry").innerHTML = back + head(kindLabel(meta), esc(meta.title)) +
      `<p class="sealed-note">This entry did not load.<span>Check the connection, then try again.</span></p>` +
      `<button class="cta" id="again" type="button"><span>Try again</span><span aria-hidden="true">→</span></button>` + nav;
    show("entry");
    $("again").onclick = async () => { await store.due(); try { await store.refresh(); } catch (x) {} route(); };
    return;
  }
  if (e.pages) return letter.show(e, meta);
  if (e.book) return book.show(e, meta);
  if (!e.blocks) {          // a kind of entry this copy of the journal does not know yet
    versionAsked = 0;
    if (await newer()) return;
    $("entry").innerHTML = back + head(kindLabel(meta), esc(e.title)) +
      `<p class="sealed-note">This entry needs the newest version of the journal.<span>Close this page completely, then open the journal again.</span></p>` + nav;
    return show("entry");
  }

  draw(back + head(kindLabel(meta), esc(e.title)), e, nav);
  noteRead(id);
}

// One entry on the page: whatever goes above it, its blocks, whatever goes below.
function draw(top, e, bottom) {
  $("entry").innerHTML = top + `<div class="blocks">${e.blocks.map(blockHTML).join("")}</div>` + bottom;
  show("entry");
  const blocks = [...$("entry").querySelectorAll(".blk")];
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(seen => seen.forEach(s => { if (s.isIntersecting) { s.target.classList.add("seen"); io.unobserve(s.target); } }), { threshold: .12 });
    blocks.forEach(b => io.observe(b));
    leaving.push(() => io.disconnect());
  } else blocks.forEach(b => b.classList.add("seen"));
  for (const el of blocks) if (el.dataset.i) fill(el, e.blocks[+el.dataset.i], e.title);
}

// The writer's preview: the same page the reader will get, with Edit above and Publish below.
function preview(meta, e, { back, go, note }) {
  leaving.forEach(stop => stop()); leaving = [];
  const p = parse(meta.date);
  draw(`<div class="ebar"><button class="backrow" id="pvBack" type="button"><b aria-hidden="true">‹</b>Edit</button></div>` +
       `<div class="ehead"><div class="ghost-day" aria-hidden="true">${pad(p.d)}</div><p class="eyebrow">${kindLabel(meta)}</p>` +
       `<p class="date">${longDate(meta.date)}</p><h1>${esc(e.title)}</h1></div>`, e,
       `<div class="pv"><p class="empty" id="pvNote">${esc(note)}</p><div class="prog" id="pvProg" hidden><i></i></div>` +
       `<button class="cta" id="pvGo" type="button"><span id="pvLabel">Publish</span><span aria-hidden="true">→</span></button></div>`);
  $("pvBack").onclick = back; $("pvGo").onclick = go;
}


/* ===================== Hearts ===================== */
const HEART = '<use href="#heart"/>';
function heart(cls) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  if (cls) s.setAttribute("class", cls);
  s.innerHTML = HEART;
  s.addEventListener("animationend", () => s.remove());
  return s;
}
function hearts(n, fall) {
  if (reduced) return;
  for (let k = 0; k < n; k++) {
    const s = heart(fall ? "fall" : ""), size = 8 + Math.pow(Math.random(), 1.6) * 24, dur = 5 + Math.random() * 4 + (30 - size) / 8;
    s.style.cssText = `width:${size}px;height:${size}px;left:${6 + Math.random() * 86}%;` +
      `--dx:${(Math.random() * 80 - 40).toFixed(0)}px;--r:${(Math.random() * 40 - 20).toFixed(0)}deg;` +
      `--sx:${((Math.random() < .5 ? -1 : 1) * (8 + Math.random() * 22)).toFixed(0)}px;` +
      `animation-duration:${dur}s;animation-delay:${(Math.random() * 2.2).toFixed(2)}s`;
    $("hearts").appendChild(s);
  }
}
function pop(x, y, n = 6, reach = 45) {
  if (reduced) return;
  const r = $("hearts").getBoundingClientRect();
  for (let k = 0; k < n; k++) {
    const s = heart("pop"), a = Math.random() * Math.PI * 2, d = 30 + Math.random() * reach, size = 10 + Math.random() * 10;
    s.style.cssText = `width:${size}px;height:${size}px;left:${x - r.left}px;top:${y - r.top}px;--dx:${(Math.cos(a) * d).toFixed(0)}px;--dy:${(Math.sin(a) * d - 30).toFixed(0)}px`;
    $("hearts").appendChild(s);
  }
}

/* ===================== Music: a soft generated piece for letters ===================== */
const music = (() => {
  let on = true, playing = false, wanted = false, ctx, master, timer, step = 0, nextT = 0;
  const CHORDS = [[50, 57, 62, 66, 69], [47, 54, 59, 62, 66], [43, 50, 55, 59, 62], [45, 52, 57, 61, 64]];
  const ORDER = [0, 1, 2, 3, 4, 3, 2, 1];
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  function note(m, t, g) {
    const o = ctx.createOscillator(), o2 = ctx.createOscillator(), a = ctx.createGain(), a2 = ctx.createGain();
    o.type = "sine"; o2.type = "triangle"; o.frequency.value = hz(m); o2.frequency.value = hz(m + 12);
    a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + .03); a.gain.exponentialRampToValueAtTime(.0001, t + 3.2);
    a2.gain.value = .18;
    o.connect(a); o2.connect(a2).connect(a); a.connect(master);
    o.start(t); o2.start(t); o.stop(t + 3.3); o2.stop(t + 3.3);
  }
  function schedule() {
    while (nextT < ctx.currentTime + .4) {
      const chord = CHORDS[Math.floor(step / 8) % CHORDS.length], k = step % 8;
      note(chord[ORDER[k]] + 12, nextT, k === 0 ? .5 : .32);
      if (k === 0) note(chord[0] - 12, nextT, .45);
      nextT += .62; step++;
    }
  }
  function build() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0;
    const delay = ctx.createDelay(1), fb = ctx.createGain(), lp = ctx.createBiquadFilter();
    delay.delayTime.value = .47; fb.gain.value = .38; lp.type = "lowpass"; lp.frequency.value = 2200;
    master.connect(lp).connect(ctx.destination);
    master.connect(delay); delay.connect(fb).connect(delay); delay.connect(lp);
  }
  function play() {
    if (playing || !on) return;
    playing = true;
    try {
      if (!ctx) build();
      ctx.resume();
      nextT = ctx.currentTime + .1;
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.linearRampToValueAtTime(.16, ctx.currentTime + 2.5);
      timer = setInterval(schedule, 120); schedule();
    } catch (e) { playing = false; }
  }
  function pause() {
    if (!playing) return;
    playing = false;
    clearInterval(timer);
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0, ctx.currentTime, .25);
  }
  return {
    start() { wanted = true; play(); },
    stop() { wanted = false; pause(); },
    toggle() {
      on = !on;
      $("musicLabel").innerHTML = `Music <b>${on ? "on" : "off"}</b>`;
      $("music").setAttribute("aria-pressed", on);
      on && wanted ? play() : pause();
    },
    hidden(h) { h ? pause() : (wanted && play()); }
  };
})();

/* ===================== A letter: envelope, then pages ===================== */
const letter = (() => {
  const HEART_PATH = "M12 21C5 15.5 2 12 2 8.2 2 5.3 4.2 3 7 3c1.9 0 3.7 1 5 2.8C13.3 4 15.1 3 17 3c2.8 0 5 2.3 5 5.2C22 12 19 15.5 12 21z";
  const P = d => `<path pathLength="1" d="${d}"/>`;
  const ICONS = {
    sun: '<circle pathLength="1" cx="12" cy="12" r="4"/>' + P("M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"),
    heart: P(HEART_PATH),
    flame: P("M12 3c1 3 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5 1-8.5z"),
    home: P("M3 11.5L12 4l9 7.5M5.5 10v10h13V10") + P("M12 17.5c-2-1.5-3-2.5-3-3.7a1.6 1.6 0 0 1 3-.8 1.6 1.6 0 0 1 3 .8c0 1.2-1 2.2-3 3.7z"),
    moon: P("M20 14.5A8.5 8.5 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z") + P("M17 3v4M15 5h4"),
    rings: '<circle pathLength="1" cx="9" cy="13" r="5.5"/><circle pathLength="1" cx="15" cy="13" r="5.5"/>' + P("M7.5 5l1.5-2 1.5 2"),
    spark: P("M12 3l1.8 6.2L20 11l-6.2 1.8L12 19l-1.8-6.2L4 11l6.2-1.8z") + P("M19 16v4M17 18h4"),
    infinity: P("M7 8.5a3.5 3.5 0 1 0 0 7c2 0 3.5-1.7 5-3.5s3-3.5 5-3.5a3.5 3.5 0 1 1 0 7c-2 0-3.5-1.7-5-3.5S9 8.5 7 8.5z")
  };
  const EASE = "cubic-bezier(.6,0,.2,1)";
  let pages = [], page = 0, turning = false, active = false, endTimer, trickle, run = 0, asked = {}, entryId = "", author = "Roy", quiet = false;
  const TILT = [-2.5, 1.8, -1.2, 3, -3.2, 2.2, -1.8, 1.2, 2.8];

  // Between a page's paragraphs: names shown one at a time, a stack of photos, a question to tap,
  // or lines that are shown one at a time as she taps.
  function widget(w, t) {
    const at = `style="animation-delay:${t.v}ms"`;
    if (w.names) {
      const h = `<div class="names">${w.names.map((n, i) => `<span class="rv" style="animation-delay:${t.v + i * 700}ms">${esc(n)}</span>`).join("")}</div>`;
      t.v += w.names.length * 700 + 300;
      return h;
    }
    if (w.photos) {
      t.v += 900;
      return `<div class="deck-wrap rv" ${at}><div class="deck" id="deck"></div>` +
        `<div class="deck-nav"><button type="button" id="deckPrev" aria-label="Previous photo">‹</button><span id="deckCount" aria-live="polite"></span>` +
        `<button type="button" id="deckNext" aria-label="Next photo">→</button></div>` +
        `<p class="deck-hint">Swipe a photo aside. Tap it to turn it over.</p></div>`;
    }
    if (w.big) {            // one word alone, written out large by hand
      const wide = Math.max(120, Math.round([...w.big].length * 50.4));          // about what the word takes at this size
      const h = `<div class="bigword"><svg role="img" aria-label="${esc(w.big)}" viewBox="0 0 ${wide} 112" style="max-width:${wide}px;animation-delay:${t.v}ms">` +
        `<text x="0" y="86" textLength="${wide - 4}" lengthAdjust="spacingAndGlyphs">${esc(w.big)}</text></svg></div>`;
      t.v += 2800;
      return h;
    }
    if (w.ref) { t.v += 700; return `<p class="ref rv" ${at}><i></i><span>${esc(w.ref)}</span><i></i></p>`; }
    if (w.picture) {
      t.v += 900;
      return `<div class="pic" id="pic" style="aspect-ratio:${w.picture.w}/${w.picture.h}"></div>`;
    }
    if (w.video) {          // a film with its own sound: the letter's music steps aside while it plays
      t.v += 900;
      return `<div class="vid rv" id="vid" ${at.replace('style="', `style="aspect-ratio:${w.video.w}/${w.video.h};`)}>${waiting("Unwrapping…")}</div>`;
    }
    if (w.frames) {         // photos of one moment, one at a time: by themselves, or a tap at a time
      t.v += 900;
      return `<div class="frames rv" ${at}><div class="frames-box" id="frames" style="aspect-ratio:${w.frames[0].w}/${w.frames[0].h}"></div>` +
        (w.auto ? "" : `<button class="ask-btn" id="askBtn" type="button"><span>${esc(w.label || "Next")}</span><span id="askCount"></span></button>`) + `</div>`;
    }
    if (w.reveal) {
      t.v += 900;
      return `<div class="reveal rv" ${at}><div class="reveal-said" id="revSaid" aria-live="polite"></div>` +
        `<button class="ask-btn" id="askBtn" type="button"><span></span><span id="askCount"></span></button></div>`;
    }
    if (w.ask) {
      t.v += 900;
      return `<div class="ask rv" ${at}><div class="ask-said" id="askSaid" aria-live="polite"></div>` +
        `<button class="ask-btn" id="askBtn" type="button"><span>${esc(w.ask.question)}</span><span id="askCount"></span></button></div>`;
    }
    return "";
  }

  // The photos: a loose stack. The top one is dragged aside to reach the next, and tapped to read its back.
  function deck(photos) {
    const box = $("deck"), n = photos.length, order = photos.map((_, i) => i), mine = run, at = page;
    const cards = photos.map((ph, i) => {
      const c = document.createElement("div"), wide = ph.w >= ph.h;
      c.className = "pc";
      c.style.cssText = `--r:${TILT[i % TILT.length]}deg;width:${wide ? 100 : 74}%;aspect-ratio:${ph.w}/${ph.h}`;
      c.innerHTML = `<div class="pc-in"><div class="pc-front"></div><div class="pc-back"><span class="pc-no" aria-hidden="true">${pad(i + 1)}</span><p>${esc(ph.caption || "")}</p></div></div>`;
      store.url(ph).then(url => {
        if (mine !== run || at !== page) return;
        const img = new Image(); img.alt = ph.caption || ""; img.draggable = false; img.src = url;
        c.querySelector(".pc-front").appendChild(img);
      }).catch(() => {});
      box.appendChild(c);
      return c;
    });
    const top = () => cards[order[0]];
    function lay() {
      order.forEach((i, k) => {
        const c = cards[i];
        c.style.zIndex = n - k;
        c.classList.toggle("top", k === 0); c.classList.toggle("deep", k > 3);
        if (k === 0) { c.tabIndex = 0; c.setAttribute("role", "button"); c.setAttribute("aria-label", `Photo ${i + 1} of ${n}.` + (photos.some(ph => ph.caption) ? " Turn it over to read its story." : "")); }
        else { c.removeAttribute("tabindex"); c.removeAttribute("role"); c.removeAttribute("aria-label"); }
      });
      $("deckCount").textContent = `${order[0] + 1} of ${n}`;
      // The stack is as tall as the tallest of the few photos showing, so nothing is cropped and little is left empty.
      box.style.height = Math.max(...order.slice(0, 4).map(i => cards[i].offsetHeight)) + 30 + "px";
    }
    const rest = c => { c.classList.remove("drag", "gone"); c.style.removeProperty("--x"); c.style.removeProperty("--dr"); };
    let busy = false;
    async function next(dir = -1) {
      if (busy || n < 2) return;
      busy = true;
      const c = top();
      c.classList.remove("drag"); c.classList.add("gone");
      c.style.setProperty("--x", dir * (box.clientWidth + 90) + "px"); c.style.setProperty("--dr", dir * 16 + "deg");
      await wait(280);
      order.push(order.shift()); c.classList.remove("flip");
      c.classList.add("drag"); rest(c); lay();               // back under the stack, without sliding there
      busy = false; buzz(8);
    }
    async function prev() {
      if (busy || n < 2) return;
      busy = true;
      top().classList.remove("flip");
      order.unshift(order.pop());
      const c = top();
      c.classList.add("drag", "gone"); c.style.setProperty("--x", -(box.clientWidth + 90) + "px"); c.style.setProperty("--dr", "-16deg");
      lay(); void c.offsetWidth; rest(c);
      await wait(280);
      busy = false; buzz(8);
    }
    const told = photos.some(ph => ph.caption);          // with nothing written on the backs, the photos do not turn over
    if (!told) box.parentNode.querySelector(".deck-hint").textContent = "Swipe a photo aside.";
    const flip = () => { if (!told) return; top().classList.toggle("flip"); buzz(10); };
    let drag = null;
    box.addEventListener("pointerdown", e => {
      if (busy || !e.target.closest(".pc.top")) return;
      drag = { x: e.clientX, id: e.pointerId, moved: false };
      try { box.setPointerCapture(e.pointerId); } catch (x) {}
    });
    box.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, c = top();
      if (!drag.moved && Math.abs(dx) < 8) return;
      drag.moved = true; c.classList.add("drag");
      c.style.setProperty("--x", dx + "px"); c.style.setProperty("--dr", dx / 18 + "deg");
    });
    const done = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, moved = drag.moved;
      drag = null;
      if (e.type === "pointercancel") return rest(top());
      if (!moved) return flip();
      if (Math.abs(dx) > 70) next(dx < 0 ? -1 : 1); else rest(top());
    };
    box.addEventListener("pointerup", done);
    box.addEventListener("pointercancel", done);
    box.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    $("deckNext").onclick = () => next(-1);
    $("deckPrev").onclick = prev;
    lay();
  }

  // A question marked "must" holds the page until every answer has been given and the last one has had its moment.
  let holdUntil = 0;
  // So do lines shown a tap at a time: the page holds until the last of them has been read.
  const gate = () => { const p = pages[page]; return p && p.paras.find(x => (x.ask && x.ask.must) || x.reveal || (x.frames && x.must)); };
  function held() {
    const w = gate();
    return !!w && ((asked[page] || 0) < (w.ask ? w.ask.answers.length : w.reveal ? w.reveal.length : w.frames.length - 1) || Date.now() < holdUntil);
  }
  function nav() {
    const lock = held();
    $("next").classList.toggle("locked", lock);
    $("next").setAttribute("aria-disabled", lock);
    $("nextLabel").textContent = lock ? (gate().reveal ? "Tap to read on" : gate().frames ? "Tap the photo" : "Tap the question") : page === pages.length - 1 ? "Close letter" : "Continue";
  }
  function nudge() {
    const b = $("askBtn");
    if (!b || b.hidden) return;
    $("card").classList.add("now");                 // the question may still be waiting its turn to appear
    b.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    b.classList.remove("nudge"); void b.offsetWidth; b.classList.add("nudge");
    buzz([12, 40, 12]);
  }

  // Lines she brings up one at a time. What follows them on the page waits until the last is showing.
  // Photos of one moment. With "auto" they follow each other by themselves; otherwise each tap brings the next,
  // and with "must" the page holds until the last one is showing.
  function frames(w) {
    const box = $("frames"), list = w.frames, n = list.length, mine = run, at = page, btn = w.auto ? null : $("askBtn"), imgs = [];
    let cur = 0;
    const want = () => w.auto ? cur : Math.min(n - 1, asked[at] || 0);
    const showAt = k => imgs.forEach((im, i) => im && im.classList.toggle("on", i === k));
    list.forEach((ph, i) => store.url(ph).then(async url => {
      if (mine !== run || at !== page) return;
      const img = new Image(); img.alt = ""; img.draggable = false; img.src = url;
      await img.decode().catch(() => {});
      if (mine !== run || at !== page) return;
      imgs[i] = img; box.appendChild(img);
      void img.offsetWidth;
      if (i === want()) img.classList.add("on");
    }).catch(() => {}));
    if (w.auto) {
      const timer = setInterval(() => {
        if (mine !== run || at !== page || !$("frames")) return clearInterval(timer);
        if (document.hidden) return;
        cur = (cur + 1) % n; showAt(cur);
      }, w.auto);
      return;
    }
    const draw = fresh => {
      const k = want();
      showAt(k);
      $("askCount").textContent = `${k + 1} of ${n}`;
      btn.hidden = k >= n - 1;
      if (fresh) { const r = box.getBoundingClientRect(); pop(r.left + r.width / 2, r.top + r.height * .3, 6, 60); }
      if (fresh && k >= n - 1 && w.hearts) { hearts(30, true); buzz([15, 70, 15, 70, 30]); }
      nav();
    };
    btn.onclick = () => { asked[at] = Math.min(n - 1, (asked[at] || 0) + 1); buzz(12); draw(true); };
    box.onclick = () => { if (!btn.hidden) btn.click(); };
    draw(false);
  }

  function film(w) {
    const box = $("vid"), mine = run, at = page;
    const here = () => mine === run && at === page && box.isConnected;
    if (w.poster) store.url(w.poster).then(url => { if (here() && !box.querySelector("video")) box.style.backgroundImage = `url(${url})`; }).catch(() => {});
    store.url(w.video).then(url => {
      if (!here()) return;
      const v = document.createElement("video");
      v.playsInline = true; v.controls = true; v.preload = "metadata"; v.src = url;
      if (box.style.backgroundImage) v.poster = box.style.backgroundImage.slice(5, -2);
      v.addEventListener("play", () => music.hidden(true));
      v.addEventListener("pause", () => { if (here()) music.hidden(document.hidden); });
      v.addEventListener("ended", () => { if (here()) { music.hidden(document.hidden); hearts(24, true); buzz([15, 70, 15, 70, 30]); } });
      box.innerHTML = ""; box.appendChild(v);
    }).catch(() => { if (here()) box.innerHTML = waiting("This film did not load. Close the letter and open it again."); });
  }

  // A picture shown whole, settling in once it has arrived.
  function picture(ph) {
    const box = $("pic"), mine = run, at = page;
    store.url(ph).then(async url => {
      if (mine !== run || at !== page) return;
      const img = new Image(); img.alt = ph.alt || ""; img.draggable = false; img.src = url;
      await img.decode().catch(() => {});
      if (mine !== run || at !== page) return;
      box.appendChild(img);
    }).catch(() => {});
  }

  function reveal(lines, w = {}) {
    const btn = $("askBtn"), said = $("revSaid"), total = lines.length, at = page;
    const draw = fresh => {
      const k = asked[at] || 0;
      said.innerHTML = lines.slice(0, k).map((l, i) => `<span class="${w.heavy ? "heavy" : ""}${fresh && i === k - 1 ? " new" : ""}">${esc(l)}</span>`).join("");
      if (fresh && k >= total && w.hearts) { hearts(30, true); buzz([15, 70, 15, 70, 30]); }
      $("askCount").textContent = `${k} of ${total}`;
      btn.firstChild.textContent = w.label || (k ? "And the next" : "Show the first");
      btn.hidden = k >= total;
      $("card").classList.toggle("holding", k < total);
      nav();
    };
    btn.onclick = () => { asked[at] = (asked[at] || 0) + 1; buzz(12); draw(true); };
    draw(false);
  }

  // A question she taps. Each tap is answered; the last answer takes the whole screen.
  function ask(a) {
    const btn = $("askBtn"), said = $("askSaid"), total = a.answers.length, at = page;
    const draw = () => {
      const k = asked[at] || 0;
      $("askCount").textContent = `${k} of ${total}`;
      if (k >= total) { said.innerHTML = `<span class="yes-block">${esc(a.answers[total - 1])}</span>`; btn.hidden = true; return; }
      said.innerHTML = a.answers.slice(0, k).map((ans, i) => `<span class="yes${i === k - 1 ? " new" : ""}" style="--s:${i}">${esc(ans)}</span>`).join("");
    };
    btn.onclick = () => {
      const r = btn.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      asked[at] = (asked[at] || 0) + 1;
      pop(x, y, 8, 60);
      if (asked[at] < total) { buzz(20); return draw(); }
      buzz([20, 60, 20, 60, 60]); hearts(30, true);
      if (a.must) { const mine = run; holdUntil = Date.now() + (reduced ? 0 : 2050); setTimeout(() => { if (mine === run && at === page) nav(); }, reduced ? 0 : 2100); }
      if (!reduced) {
        const a0 = appBox(), f = document.createElement("div");
        f.className = "yesfill"; f.textContent = a.answers[total - 1];
        Object.assign(f.style, { left: a0.left + "px", width: a0.width + "px" });
        document.body.appendChild(f);
        const at0 = `${x - a0.left}px ${y}px`;
        f.animate([{ clipPath: `circle(0 at ${at0})` }, { clipPath: `circle(150% at ${at0})` }], { duration: 520, easing: EASE, fill: "both" })
          .finished.then(() => wait(1100)).then(() => f.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, fill: "both" }).finished).then(() => f.remove());
      }
      draw();
    };
    draw();
  }

  function render(dir = 1) {
    const p = pages[page], card = $("card"), t = { v: 350 };
    clearTimeout(endTimer);
    let html = `<div class="ghost" aria-hidden="true" style="--from:${dir >= 0 ? 46 : -46}px">${pad(page + 1)}</div>`;
    if (p.icon && ICONS[p.icon]) html += `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[p.icon]}</svg>`;
    if (p.title) { html += `<h2>${words(p.title, t, 120)}</h2>`; t.v += 250; }
    let after = false;
    p.paras.forEach((para, k) => {
      if (!Array.isArray(para)) { html += widget(para, t); after = after || !!para.reveal; return; }
      if (p.lines) t.v = 500 + k * 1700;          // each line alone, on the icon's beat
      html += (after ? '<p class="after">' : "<p>") + para.map(s => { const h = words(s, t, p.lines ? 130 : 95); t.v += p.lines ? 0 : 320; return h; }).join(" ") + "</p>";
      t.v += 380;
    });
    if (p.sign) {
      html += `<div class="sign"><svg role="img" aria-label="${esc(p.sign)}" style="animation-delay:${t.v}ms"><text x="0" y="24">${esc(p.sign)}</text></svg></div>`;
      t.v += 2300;
      if (p.kiss) html += `<a class="kiss rv" style="animation-delay:${t.v}ms" id="kiss" target="_blank" rel="noopener" href="https://wa.me/${encodeURIComponent(p.kiss)}">` +
        (quiet ? `Talk to ${author}<span aria-hidden="true">↗</span></a>` : `<svg class="beat" viewBox="0 0 24 24" aria-hidden="true">${HEART}</svg>Send ${author} a kiss</a>`);
    }
    card.className = "card" + (p.lines ? " lines" : "");
    card.innerHTML = html;
    const st = card.querySelector(".sign text");
    if (st) {                                     // keep the sign-off on one line on narrow phones
      const room = card.querySelector(".sign").clientWidth, len = st.getComputedTextLength();
      if (len > room) st.style.fontSize = (19 * room / len).toFixed(2) + "px";
    }
    [...$("ticks").children].forEach((tick, n) => tick.classList.toggle("on", n <= page));
    $("count").textContent = `${page + 1} of ${pages.length}`;
    $("back").disabled = page === 0;
    const last = page === pages.length - 1;
    if (last) noteRead(entryId, true);
    $("nextGlyph").innerHTML = last ? (quiet ? "×" : `<svg viewBox="0 0 24 24">${HEART}</svg>`) : "→";
    nav();
    window.scrollTo(0, 0);
    if (p.hearts) endTimer = setTimeout(() => { hearts(30, true); buzz([15, 70, 15, 70, 30]); }, reduced ? 0 : t.v - 900);
    for (const w of p.paras) { if (w.photos) deck(w.photos); if (w.ask) ask(w.ask); if (w.reveal) reveal(w.reveal, w); if (w.picture) picture(w.picture); if (w.frames) frames(w); if (w.video) film(w); }
    const kiss = $("kiss");
    if (kiss && !quiet) kiss.onclick = () => {
      const r = kiss.getBoundingClientRect();
      kiss.classList.remove("sent"); void kiss.offsetWidth; kiss.classList.add("sent");
      pop(r.left + 26, r.top + r.height / 2, 16, 70);
      hearts(10); buzz(25);
    };
  }

  async function go(d) {
    const n = page + d;
    if (n < 0 || turning) return;
    if (d > 0 && held()) return nudge();
    if (n >= pages.length) return close();
    turning = true;
    const card = $("card"), glyph = $("nextGlyph"), mine = run;
    if (d > 0) { glyph.classList.remove("fly"); void glyph.offsetWidth; glyph.classList.add("fly"); }
    card.classList.add(d > 0 ? "leave-l" : "leave-r");
    await wait(260);
    if (mine !== run) return;
    page = n; render(d);
    card.classList.add(d > 0 ? "enter-r" : "enter-l");
    turning = false;
  }

  // Full screen where the browser allows it (Android and desktop; iPhones do not).
  function fullScreen(on) {
    try {
      const el = document.documentElement, d = document, activeEl = d.fullscreenElement || d.webkitFullscreenElement;
      const fn = on ? (el.requestFullscreen || el.webkitRequestFullscreen) : (d.exitFullscreen || d.webkitExitFullscreen);
      if (!fn || on === !!activeEl) return;
      const r = fn.call(on ? el : d);
      if (r && r.catch) r.catch(() => {});
    } catch (e) {}
  }

  // The sheet that rises out of the envelope grows until it is the page itself.
  function appBox() {
    const a = document.querySelector(".app").getBoundingClientRect();
    return { left: a.left, top: 0, width: a.width, height: innerHeight };
  }
  function makeGrow() {
    const g = document.createElement("div"), a = appBox();
    g.className = "grow";
    Object.assign(g.style, { left: a.left + "px", top: "0", width: a.width + "px", height: a.height + "px" });
    document.body.appendChild(g);
    return g;
  }
  function sheetTransform() {
    const r = document.querySelector(".sheet").getBoundingClientRect(), a = appBox();
    return `translate(${r.left - a.left}px, ${r.top - a.top}px) scale(${r.width / a.width}, ${r.height / a.height})`;
  }
  function swap(id) {                // show one of the two letter screens without the screen fade
    $("cover").hidden = id !== "cover"; $("letter").hidden = id !== "letter";
    $(id).classList.remove("in", "out", "lift");
    window.scrollTo(0, 0);
  }

  async function open() {
    if ($("open").disabled) return;
    $("open").disabled = true;
    const mine = run;
    fullScreen(true); buzz(30);
    noteRead(entryId);
    if (!quiet) music.start();
    $("env").classList.add("opening");
    if (!quiet) hearts(10);
    await wait(1750);
    if (mine !== run) return;
    page = 0;
    if (reduced) { swap("letter"); render(); }
    else {
      const g = makeGrow();
      await g.animate([{ transform: sheetTransform() }, { transform: "none" }], { duration: 750, easing: EASE, fill: "both" }).finished;
      if (mine !== run) return g.remove();
      swap("letter"); render();
      g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 600, fill: "both" }).finished.then(() => g.remove());
    }
    if ($("video").src) $("video").play().catch(() => {});
  }

  async function close() {
    if (turning) return;
    turning = true;
    const mine = run;
    clearTimeout(endTimer);
    if (document.fullscreenElement || document.webkitFullscreenElement) { fullScreen(false); await wait(350); }
    const g = reduced ? null : makeGrow();
    if (g) await g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350, fill: "both" }).finished;
    if (mine !== run) return g && g.remove();
    $("video").pause();
    swap("cover");
    if (g) {                           // the page folds back down into the envelope
      await g.animate([{ transform: "none" }, { transform: sheetTransform() }], { duration: 750, easing: EASE, fill: "both" }).finished;
      g.remove();
    }
    $("env").classList.remove("opening");
    music.stop();
    await wait(1700);                  // sheet down, flap closed, seal re-formed
    if (mine !== run) return;
    $("open").disabled = false;
    turning = false;
  }

  $("open").onclick = open;
  $("env").onclick = open;
  $("next").onclick = () => go(1);
  $("back").onclick = () => go(-1);
  $("music").onclick = () => music.toggle();
  $("video").addEventListener("loadeddata", () => $("portrait").classList.add("ready"));
  $("video").addEventListener("animationend", e => { if (e.animationName === "wash") $("portrait").classList.add("washed"); });
  // A tap on the page shows the rest of its words at once, for a faster reader.
  $("card").addEventListener("click", e => { if (!e.target.closest("a")) $("card").classList.add("now"); });
  document.addEventListener("keydown", e => {
    if ($("letter").hidden) return;
    if (e.key === "ArrowRight") go(1);
    if (e.key === "ArrowLeft") go(-1);
  });
  let sx = null, sy = 0;
  $("card").addEventListener("touchstart", e => { if (e.target.closest(".deck")) { sx = null; return; } sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  $("card").addEventListener("touchend", e => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  }, { passive: true });

  return {
    icons: Object.keys(ICONS),
    show(e, meta) {
      active = true; run++;
      pages = e.pages; page = 0; turning = false; asked = {}; holdUntil = 0; entryId = meta.id || "";
      author = PEOPLE[meta.id ? authorOf(meta) : writerWho()];      // a preview has no id yet: it is the writer's own
      // A quiet letter: no music, no hearts, and plainer words on the envelope.
      quiet = !!e.quiet;
      $("cover").classList.toggle("quiet", quiet); $("music").hidden = quiet;
      document.querySelector("#cover .only").textContent = e.coverLine || (quiet ? "A letter for you." : "For your eyes only, my love.");
      $("open").firstElementChild.textContent = quiet ? "Open the letter" : "Open my love letter";
      $("coverEyebrow").textContent = e.summary || "A private letter";
      $("coverTitle").textContent = e.title;
      $("coverBack").href = meta.back || `#/m/${meta.date.slice(0, 7)}`;      // a writer's preview goes back to publishing
      $("coverBack").lastChild.textContent = meta.backLabel || MONTHS[parse(meta.date).m - 1];
      $("env").classList.remove("opening");
      $("open").disabled = false;
      $("ticks").innerHTML = pages.map(() => "<i></i>").join("");
      $("portrait").classList.remove("ready", "washed");
      $("video").removeAttribute("src");
      $("portraitRow").hidden = !e.portrait;
      if (e.portrait) store.url(e.portrait).then(url => { if (active && pages === e.pages) { $("video").src = url; if (!$("letter").hidden) $("video").play().catch(() => {}); } })
        .catch(() => { $("portraitRow").hidden = true; });
      show("cover");
      clearInterval(trickle);
      if (!quiet) trickle = setInterval(() => { if (!document.hidden) hearts(1); }, 1500);
    },
    leave() {
      if (!active) return;
      active = false; run++;
      clearTimeout(endTimer); clearInterval(trickle);
      music.stop(); $("video").pause(); fullScreen(false);
      document.querySelectorAll(".grow, .yesfill").forEach(g => g.remove());
      $("hearts").innerHTML = "";
      $("env").classList.remove("opening");
    }
  };
})();

/* ===================== A book: finished pages, read one at a time ===================== */
// The pages are pictures of a document made elsewhere, shown exactly as they were made.
// The place reached is kept on this phone, so a long letter can be put down and picked up.
const book = (() => {
  const PLACE = "journal.place.v1";
  let pages = [], chapters = [], at = 0, id = "", run = 0, backTo = "#/";
  const places = () => { try { return JSON.parse(localStorage.getItem(PLACE) || "{}"); } catch (e) { return {}; } };
  const keep = () => { if (!id) return; try { const p = places(); if (at > 0) p[id] = at; else delete p[id]; localStorage.setItem(PLACE, JSON.stringify(p)); } catch (e) {} };
  const here = () => !$("entry").hidden && !!$("bkImg");
  async function turn(n, remember = true) {
    if (n < 0) return;
    if (n >= pages.length) { location.hash = backTo; return; }
    at = n;
    if (remember) keep();
    const mine = ++run, img = $("bkImg"), ch = [...chapters].reverse().find(c => c.page - 1 <= at && (!c.to || at <= c.to - 1));      // a chapter may end before the next begins
    $("bkCount").textContent = `${at + 1} of ${pages.length}`;
    $("bkWhere").textContent = ch ? ch.title : "";
    $("bkBar").style.transform = `scaleX(${(at + 1) / pages.length})`;
    $("bkBack").disabled = at === 0;
    $("bkNextLabel").textContent = at === pages.length - 1 ? "Close" : "Next";
    $("bkResume").hidden = true; $("bkMsg").hidden = true;
    $("bkList").querySelectorAll("button").forEach(b => b.classList.toggle("on", !!ch && +b.dataset.p === ch.page));
    img.classList.add("turning");
    try {
      const url = await store.url(pages[at]);
      if (mine !== run || !here()) return;
      img.src = url; img.alt = `Page ${at + 1} of ${pages.length}`;
      await img.decode().catch(() => {});
    } catch (e) { if (mine === run && here()) $("bkMsg").hidden = false; return; }
    if (mine !== run || !here()) return;
    img.classList.remove("turning");
    window.scrollTo(0, 0);
    if (at === pages.length - 1) noteRead(id, true);
    for (const k of [at + 1, at + 2]) if (pages[k]) store.url(pages[k]).catch(() => {});      // the next pages, ahead of her
  }
  document.addEventListener("keydown", e => {
    if (!here()) return;
    if (e.key === "ArrowRight") turn(at + 1);
    if (e.key === "ArrowLeft") turn(at - 1);
  });
  return {
    show(e, meta) {
      pages = e.book.pages; chapters = e.book.chapters || []; id = meta.id || ""; at = 0; run++;
      backTo = `#/m/${meta.date.slice(0, 7)}`;
      const saved = Math.min(places()[id] || 0, pages.length - 1), first = pages[0];
      $("entry").innerHTML = `<div class="book">
        <div class="ebar bk-top"><a class="backrow" href="${backTo}"><b aria-hidden="true">‹</b>${MONTHS[parse(meta.date).m - 1]}</a>` +
          `<button class="bk-ch" id="bkOpen" type="button" aria-expanded="false" aria-controls="bkList">Chapters</button></div>
        <div class="bk-prog"><i id="bkBar"></i></div>
        <div class="bk-list" id="bkList" hidden>${[{ title: "Cover", page: 1 }, ...chapters].map(c =>
          `<button type="button" data-p="${c.page}"><b>${esc(c.title)}</b><span>${c.page}</span></button>`).join("")}</div>
        <button class="bk-resume" id="bkResume" type="button" hidden><span>Continue from page ${saved + 1}</span><span aria-hidden="true">→</span></button>
        <div class="bk-page" id="bkPage" style="aspect-ratio:${first.w || 876}/${first.h || 1884}"><img id="bkImg" alt="" draggable="false">` +
          `<button class="bk-msg" id="bkMsg" type="button" hidden>This page did not load. Tap to try again.</button></div>
        <div class="bk-nav"><button class="back" id="bkBack" type="button" aria-label="Previous page">‹</button>` +
          `<span class="count"><span id="bkCount" aria-live="polite"></span><b id="bkWhere"></b></span>` +
          `<button class="cta" id="bkNext" type="button"><span id="bkNextLabel">Next</span><span aria-hidden="true">→</span></button></div>
      </div>`;
      show("entry");
      $("tabs").hidden = true;
      const list = $("bkList"), toggle = on => { list.hidden = !on; $("bkOpen").setAttribute("aria-expanded", on); $("bkOpen").textContent = on ? "Close" : "Chapters"; };
      $("bkOpen").onclick = () => toggle(list.hidden);
      list.onclick = ev => { const b = ev.target.closest("button"); if (b) { toggle(false); turn(+b.dataset.p - 1); } };
      $("bkNext").onclick = () => turn(at + 1);
      $("bkBack").onclick = () => turn(at - 1);
      $("bkResume").onclick = () => turn(saved);
      $("bkMsg").onclick = () => turn(at, false);
      // A tap on the right of the page turns it on, on the left turns it back; so does a sideways swipe.
      const pg = $("bkPage"); let sx = null, sy = 0, swiped = false;
      pg.addEventListener("click", ev => {
        if (swiped) { swiped = false; return; }
        if (ev.target.closest("#bkMsg")) return;
        const r = pg.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width;
        if (x > .62) turn(at + 1); else if (x < .38) turn(at - 1);
      });
      pg.addEventListener("touchstart", ev => { sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; swiped = false; }, { passive: true });
      pg.addEventListener("touchend", ev => {
        if (sx === null) return;
        const dx = ev.changedTouches[0].clientX - sx, dy = ev.changedTouches[0].clientY - sy; sx = null;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { swiped = true; turn(at + (dx < 0 ? 1 : -1)); }
      }, { passive: true });
      noteRead(id);
      turn(0, false);                     // opening at the cover does not lose the place
      $("bkResume").hidden = saved < 1;
    }
  };
})();

/* ===================== Passcode ===================== */
$("gateForm").addEventListener("submit", async e => {
  e.preventDefault();
  const input = $("code"), msg = $("gateMsg");
  if (!input.value.trim() || $("unlock").disabled) return;
  $("unlock").disabled = true; $("unlockLabel").textContent = "Opening…";
  msg.className = "gate-msg"; msg.textContent = "";
  try {
    if (!window.crypto || !crypto.subtle) throw new Error("setup");
    await store.unlock(input.value);
    input.value = ""; input.blur();
    input.classList.add("good"); $("unlock").classList.add("won"); buzz([20, 40, 20]);
    await wait(650);
    $("gate").classList.add("out", "lift");
    await wait(700);
    route();
  } catch (err) {
    msg.className = "gate-msg bad";
    msg.textContent = err.message === "setup"
      ? "This journal cannot be opened in this browser. Open the link in Safari or Chrome."
      : "That passcode is not right. Try again.";
    const col = document.querySelector(".gate-col");
    col.classList.remove("shake"); input.classList.remove("bad"); void col.offsetWidth;
    col.classList.add("shake"); input.classList.add("bad"); buzz(60);
    input.select();
  } finally {
    $("unlock").disabled = false; $("unlockLabel").textContent = "Unlock";
  }
});
$("code").addEventListener("input", e => e.target.classList.toggle("has", !!e.target.value));

const writing = { store, $, show, esc, pad, parse, longDate, atTime, preview, letter, WRITER, WHO, PEOPLE, token: writerToken, signOut,
  who: writerWho, me: () => PEOPLE[writerWho()], them: () => PEOPLE[writerWho() === "roy" ? "ciku" : "roy"] };

/* ===================== Start ===================== */
document.querySelector(".app").addEventListener("pointerdown", e => {
  if ($("gate").hidden && !e.target.closest("button, a, iframe, video, canvas, form")) pop(e.clientX, e.clientY);
});
document.addEventListener("visibilitychange", () => music.hidden(document.hidden));
window.addEventListener("hashchange", () => { leaving.forEach(stop => stop()); leaving = []; if ($("gate").hidden) route(); });

try {
  await store.init();
  if (await store.resume()) route(); else show("gate");
} catch (e) {
  show("gate");
  $("gateMsg").className = "gate-msg bad";
  $("gateMsg").textContent = "The journal could not be reached. Check the connection and open the link again.";
}
