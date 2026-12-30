// The writer's screens. Loaded only when someone goes to write, so the reader
// never downloads it. Everything is locked on this phone before it leaves:
// the storage is sent locked files, a date and a time, and nothing readable.

export const MAX_BYTES = 150 * 1024 * 1024, BIG = 40 * 1024 * 1024, MAX_PHOTOS = 12;
const ZONE = "+03:00";          // opening times are East Africa Time
let c;                          // what app.js lends: store, $, show, preview …
let draft = blank();

function blank() {
  return { id: hex(8), date: new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), time: "", title: "", words: "", files: [] };
}
export function hex(n) { return [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, "0")).join(""); }
const b64 = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
export const size = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const opens = d => Date.parse(`${d.date}T${d.time || "00:00"}:00${ZONE}`);
export const whenLine = (d, done) => !d.date ? "" : opens(d) > Date.now()
  ? `Sealed until ${c.longDate(d.date)}${c.atTime(d)}, East Africa Time.`
  : done ? "Ciku can open it now." : "Ciku can open it as soon as it is published.";

export async function open(which, ctx, sub, id) {
  c = ctx;
  if (which === "writer" || !c.token()) return signIn();
  c.store.setWriter(async name => (await call("/links", { names: [name] })).urls[name]);
  if (sub === "manage") {
    const m = await import("./manage.js" + new URL(import.meta.url).search);
    m.use(c, { call, send, hex, b64, composer });
    return m.open(id);
  }
  if (sub === "upload") return form();
  if (sub === "new" || sub === "ready" || sub === "letter") return (await composer()).open(sub);
  home();
}
// The written-entry editor is its own file, fetched only when it is wanted.
const composer = async () => { const m = await import("./compose.js" + new URL(import.meta.url).search); m.use(c, { publish, previewUI, photo, hex, size, whenLine, MAX_BYTES }); return m; };

/* ---------- Where writing starts ---------- */
async function home() {
  const draft = await (await composer()).saved();
  c.$("write").innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Roy &amp; Ciku</p>
      <h1>Write</h1>
      <p class="status">This tab shows on this phone only.</p>
    </div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">New</div><div class="col">
      <a class="act" href="#/write/new"><span>${draft ? (draft.editing ? "Continue editing" : "Continue your draft") : "Write an entry"}</span><span aria-hidden="true">→</span></a>
      <p class="empty">${draft ? `“${c.esc(draft.title.trim() || "Untitled")}” is saved on this phone, unpublished.` : "A letter, a moment, a note, a prayer, gratitude or a memory, in your own words."}</p>
      <a class="act" href="#/write/upload"><span>Upload finished content</span><span aria-hidden="true">→</span></a>
      <p class="empty">A finished video, photos, a recording, a PDF or a page.</p>
    </div></div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Published</div><div class="col">
      <a class="act" href="#/write/manage"><span>Manage entries</span><span aria-hidden="true">→</span></a>
      <p class="empty">Edit, reschedule or delete what is in the journal, and download a copy of everything.</p>
    </div></div>`;
  c.show("write");
}

/* ---------- Talking to the writer's side ---------- */
async function call(path, body) {
  const r = await fetch(c.store.write + path, { method: "POST", headers: { authorization: "Bearer " + c.token(), "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  if (r.status === 401) { try { localStorage.removeItem(c.WRITER); } catch (e) {} throw new Error("writer"); }
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))).error) || "failed");
  return r.json();
}
function send(url, bytes, progress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.upload.onprogress = e => progress(e.loaded);
    x.onload = () => x.status >= 200 && x.status < 300 ? ok() : no(new Error("upload"));
    x.onerror = x.ontimeout = () => no(new Error("upload"));
    x.send(new Blob([bytes]));
  });
}

/* ---------- Signing in as the writer ---------- */
function signIn() {
  c.$("write").innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Roy &amp; Ciku</p>
      <h1>Writer</h1>
      <p class="status">Only the writer can add to the journal.</p>
    </div>
    <form class="wform" id="wSign" autocomplete="off">
      <div class="gs"><div class="gutter-label" aria-hidden="true">Sign in</div><div class="col">
        <label class="fl" for="wPass">Writer passphrase</label>
        <input class="fi" id="wPass" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="wMsg">
        <p class="gate-msg" id="wMsg" role="status"></p>
      </div></div>
      <button class="cta" id="wIn" type="submit"><span>Sign in</span><span aria-hidden="true">→</span></button>
    </form>`;
  c.show("write");
  c.$("wSign").onsubmit = async ev => {
    ev.preventDefault();
    const pass = c.$("wPass").value.trim(), msg = c.$("wMsg"), btn = c.$("wIn");
    if (!pass || btn.disabled) return;
    btn.disabled = true; btn.firstChild.textContent = "Checking…"; msg.className = "gate-msg"; msg.textContent = "";
    try {
      const r = await fetch(c.store.write + "/salt", { cache: "no-store" });
      if (r.status === 404) throw new Error("unset");
      if (!r.ok) throw new Error("failed");
      const { salt, iter } = await r.json();
      const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: Uint8Array.from(atob(salt), ch => ch.charCodeAt(0)), iterations: iter, hash: "SHA-256" }, material, 256);
      localStorage.setItem(c.WRITER, b64(new Uint8Array(bits)));
      await call("/check");
      c.$("wPass").value = "";
      if (location.hash === "#/write") home(); else location.hash = "#/write";
    } catch (e) {
      try { localStorage.removeItem(c.WRITER); } catch (x) {}
      msg.className = "gate-msg bad";
      msg.textContent = e.message === "writer" ? "That passphrase is not right. Try again."
        : e.message === "unset" ? "No writer passphrase has been set yet."
        : "The journal could not be reached. Check the connection and try again.";
    } finally { btn.disabled = false; btn.firstChild.textContent = "Sign in"; }
  };
}

/* ---------- What kind of thing was chosen ---------- */
function kindOf(file) {
  const t = file.type || "", n = file.name.toLowerCase();
  if (t.startsWith("image/")) return "photo";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (t === "application/pdf" || n.endsWith(".pdf")) return "pdf";
  if (t === "text/html" || /\.html?$/.test(n)) return "html";
  return "";
}
// One video, one recording, one PDF or one page; or up to twelve photos, which may be added to.
function choose(picked) {
  const kinds = picked.map(kindOf);
  if (kinds.includes("")) return "That kind of file cannot be shown in the journal. Choose a video, photos, a recording, a PDF or an HTML page.";
  const big = picked.find(f => f.size > MAX_BYTES);
  if (big) return `${big.name} is ${size(big.size)}. The largest a file can be is ${size(MAX_BYTES)}.`;
  if (kinds.every(k => k === "photo")) {
    const had = draft.files.length && draft.files.every(f => kindOf(f) === "photo") ? draft.files : [];
    if (had.length + picked.length > MAX_PHOTOS) return `An entry holds up to ${MAX_PHOTOS} photos.`;
    draft.files = [...had, ...picked];
    return "";
  }
  if (picked.length > 1) return "Choose one video, one recording, one PDF or one page. Only photos can be several.";
  draft.files = picked;
  return "";
}

/* ---------- The upload form ---------- */
function form() {
  const p = c.parse(draft.date || blank().date);
  c.$("write").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${c.pad(p.d)}</div>
      <p class="eyebrow">Write</p>
      <h1>Upload</h1>
      <p class="status">A finished video, photos, a recording, a PDF or a page.</p>
    </div>
    <form class="wform" id="wForm" autocomplete="off" novalidate>
      <div class="gs"><div class="gutter-label" aria-hidden="true">When</div><div class="col">
        <label class="fl" for="wDate">Date</label>
        <input class="fi has" id="wDate" type="date" value="${draft.date}">
        <label class="fl" for="wTime">Opens at <span>(optional)</span></label>
        <input class="fi" id="wTime" type="time" value="${draft.time}">
        <p class="empty when" id="wWhen"></p>
      </div></div>
      <div class="gs"><div class="gutter-label" aria-hidden="true">What</div><div class="col">
        <label class="fl" for="wTitle">Title</label>
        <input class="fi" id="wTitle" type="text" maxlength="80" value="${c.esc(draft.title)}">
        <label class="act" for="wFile"><span id="wPick">Choose a file</span><span aria-hidden="true">→</span></label>
        <input class="vh" id="wFile" type="file" multiple accept="video/*,image/*,audio/*,application/pdf,text/html,.html,.htm">
        <div class="files" id="wFiles"></div>
        <label class="fl" for="wWords">A few words <span>(optional)</span></label>
        <textarea class="fi" id="wWords" rows="4">${c.esc(draft.words)}</textarea>
        <p class="gate-msg" id="wMsg" role="status"></p>
      </div></div>
      <button class="cta" id="wGo" type="submit"><span>Preview</span><span aria-hidden="true">→</span></button>
    </form>`;
  c.show("write");
  const $ = c.$, msg = $("wMsg");
  const say = (text, bad) => { msg.className = "gate-msg" + (bad ? " bad" : ""); msg.textContent = text; };
  const marks = () => { for (const id of ["wTime", "wTitle", "wWords"]) $(id).classList.toggle("has", !!$(id).value); $("wWhen").textContent = whenLine(draft); };
  const files = () => {
    $("wFiles").innerHTML = draft.files.map((f, i) => `<div class="frow"><b>${c.esc(f.name)}</b><span>${size(f.size)}</span><button type="button" data-i="${i}">Remove</button></div>`).join("");
    $("wPick").textContent = !draft.files.length ? "Choose a file" : kindOf(draft.files[0]) === "photo" ? "Add more photos" : "Choose a different file";
  };
  $("wDate").oninput = e => { draft.date = e.target.value; marks(); };
  $("wTime").oninput = e => { draft.time = e.target.value; marks(); };
  $("wTitle").oninput = e => { draft.title = e.target.value; marks(); };
  $("wWords").oninput = e => { draft.words = e.target.value; marks(); };
  $("wFile").onchange = e => {
    const problem = choose([...e.target.files]);
    e.target.value = "";
    files();
    const heavy = draft.files.find(f => f.size > BIG);
    say(problem || (heavy ? `${heavy.name} is ${size(heavy.size)}. It will take a while to upload, and for Ciku to open on mobile data.` : ""), !!problem);
  };
  $("wFiles").onclick = e => { const b = e.target.closest("button"); if (b) { draft.files.splice(+b.dataset.i, 1); files(); say(""); } };
  $("wForm").onsubmit = async ev => {
    ev.preventDefault();
    const btn = $("wGo");
    if (btn.disabled) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return say("Choose a date.", true);
    if (!draft.title.trim()) return say("Give it a title.", true);
    if (!draft.files.length) return say("Choose a file.", true);
    btn.disabled = true; btn.firstChild.textContent = "Preparing…"; say("");
    try { show(await prepare()); }
    catch (e) { say(e.message === "photo" ? "One of the photos could not be read on this phone." : "The file could not be read. Try choosing it again.", true); }
    finally { btn.disabled = false; btn.firstChild.textContent = "Preview"; }
  };
  marks(); files();
}

/* ---------- From chosen files to an entry ---------- */
// Photos are redrawn smaller, which also leaves behind where and when they were taken.
export async function photo(file) {
  if (file.type === "image/gif") return { bytes: await file.arrayBuffer(), mime: "image/gif" };
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!bmp) throw new Error("photo");
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height); g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(done => canvas.toBlob(done, "image/jpeg", .86));
  if (!blob) throw new Error("photo");
  return { bytes: await blob.arrayBuffer(), mime: "image/jpeg" };
}
const MIME = { video: "video/mp4", audio: "audio/mpeg", pdf: "application/pdf", html: "text/html" };
async function prepare() {
  const kind = kindOf(draft.files[0]), parts = [];
  for (const f of draft.files) {
    const got = kind === "photo" ? await photo(f) : { bytes: await f.arrayBuffer(), mime: kind === "pdf" || kind === "html" ? MIME[kind] : f.type || MIME[kind] };
    parts.push({ ...got, name: hex(12) + ".sealed" });
  }
  for (const part of parts) c.store.hold(part.name, part.bytes);
  const ref = part => ({ file: part.name, mime: part.mime });
  const blocks = [kind === "photo" && parts.length > 1 ? { type: "photos", items: parts.map(ref) }
                : kind === "audio" ? { type: "audio", ...ref(parts[0]), title: draft.title.trim() }
                : { type: kind, ...ref(parts[0]) }];
  const paras = draft.words.split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (paras.length) blocks.push({ type: "text", paras });
  const label = { photo: "moment", video: "video", audio: "voice", pdf: "pdf", html: "page" }[kind];
  const entry = { date: draft.date, ...(draft.time ? { time: draft.time } : {}), kind: label, title: draft.title.trim(),
                  summary: paras.join(" ").slice(0, 120), made: "upload", blocks };
  return { entry, parts };
}

/* ---------- Preview, then publish ---------- */
function show(ready) {
  const { entry } = ready;
  c.preview({ date: entry.date, time: entry.time, kind: entry.kind }, entry,
    { back: form, go: () => publish(ready, draft.id, previewUI(), () => { draft = blank(); return { label: "Upload another", go: form }; }),
      note: "This is how Ciku will see it. " + whenLine(draft) });
}
// The controls publishing drives: on the preview page, or wherever else it is started from.
export const previewUI = () => ({ go: c.$("pvGo"), back: c.$("pvBack"), label: c.$("pvLabel"), note: c.$("pvNote"), bar: c.$("pvProg") });
export async function publish({ entry, parts, kept = [] }, id, ui, after) {
  const btn = ui.go, note = ui.note, bar = ui.bar;
  if (btn.disabled) return;
  const say = (text, bad) => { note.className = "empty" + (bad ? " bad" : ""); note.textContent = text; };
  btn.disabled = true; ui.back.disabled = true; ui.label.textContent = "Publishing…";
  bar.hidden = false; bar.firstChild.style.transform = "scaleX(0)";
  try {
    say("Locking it on this phone…");
    const locked = [];
    for (const part of parts) locked.push({ name: part.name, bytes: await c.store.seal(part.bytes) });
    const page = { name: hex(12) + ".sealed", bytes: await c.store.seal(new TextEncoder().encode(JSON.stringify(entry))) };
    const meta = b64(await c.store.seal(new TextEncoder().encode(JSON.stringify({ kind: entry.kind, title: entry.title, summary: entry.summary }))));
    const all = [...locked, page], total = all.reduce((n, f) => n + f.bytes.length, 0);
    const { urls } = await call("/uploads", { files: all.map(f => ({ name: f.name, size: f.bytes.length })) });
    let done = 0;
    for (const f of all) {
      await send(urls[f.name], f.bytes, sent => {
        const part = Math.min(1, (done + sent) / total);
        bar.firstChild.style.transform = `scaleX(${part})`;
        say(`Uploading… ${Math.round(part * 100)}%`);
      });
      done += f.bytes.length;
    }
    say("Adding it to the journal…");
    await call("/entry", { id, date: entry.date, ...(entry.time ? { time: entry.time } : {}), meta, file: page.name, media: [...locked.map(f => f.name), ...kept] });
    await c.store.refresh().catch(() => {});
    published(id, entry, await after());
  } catch (e) {
    bar.hidden = true; btn.disabled = false; ui.back.disabled = false; ui.label.textContent = "Publish";
    if (e.message === "writer") { say("You have been signed out as the writer. Sign in again, then publish.", true); return; }
    say("It did not go through, and nothing was added to the journal. Check the connection and publish again.", true);
  }
}
function published(id, entry, again) {
  const link = location.origin + location.pathname + "#/e/" + id, when = whenLine(entry, true);
  c.$("write").innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Write</p>
      <h1>Published</h1>
      <p class="status">${c.esc(entry.title)}</p>
    </div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Done</div><div class="col">
      <p class="empty">${c.esc(when)}</p>
      <a class="act" href="https://wa.me/?text=${encodeURIComponent(link)}" target="_blank" rel="noopener"><span>Share on WhatsApp</span><span aria-hidden="true">↗</span></a>
      <a class="act" href="#/e/${id}"><span>Open the entry</span><span aria-hidden="true">→</span></a>
      <button class="act" id="wAgain" type="button"><span>${again.label}</span><span aria-hidden="true">→</span></button>
    </div></div>`;
  c.show("write");
  c.$("wAgain").onclick = again.go;
}
