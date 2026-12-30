// Writing an entry in the journal's own words: a preset, then blocks (or pages,
// for a letter), saved on this phone as it is typed, previewed, then published
// through the same path as an upload.
//
// The draft is the truth. Every field writes into it as it is typed, and the
// screen is always drawn from it, so re-drawing never loses a word. Nothing is
// written to the phone's storage before the saved draft has been read back.

// What write.js lends, handed over rather than imported: importing it again here
// would load a second copy of it, one that has never been told who the writer is.
let c, publish, previewUI, photo, hex, size, whenLine, MAX_BYTES;
let draft = null, loaded = false, canSave = true, timer = 0, ready = null;
export const use = (ctx, lent) => { c = ctx; ({ publish, previewUI, photo, hex, size, whenLine, MAX_BYTES } = lent); };

/* ---------- The draft, kept on this phone ---------- */
const db = () => new Promise((ok, no) => {
  const r = indexedDB.open("journal-writer", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("drafts");
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = async (mode, work) => {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction("drafts", mode), rq = work(t.objectStore("drafts"));
    t.oncomplete = () => ok(rq.result); t.onerror = t.onabort = () => no(t.error);
  });
};
async function load() {
  if (loaded) return;
  try { draft = (await tx("readonly", s => s.get("write"))) || null; } catch (e) { canSave = false; }
  loaded = true;
}
export async function saved() { await load(); return draft && hasWriting(draft) ? draft : null; }
async function save() {
  clearTimeout(timer); timer = 0;
  if (!loaded || !draft || !canSave) return;
  try { await tx("readwrite", s => s.put(draft, "write")); note("Draft saved on this phone."); }
  catch (e) { canSave = false; note("This browser cannot save drafts. Keep this page open until you publish.", true); }
}
const touch = () => { clearTimeout(timer); timer = setTimeout(save, 500); };
const note = (text, bad) => { const el = c.$("eSaved"); if (el) { el.className = "empty" + (bad ? " bad" : ""); el.textContent = text; } };
addEventListener("pagehide", () => { if (timer) save(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && timer) save(); });

/* ---------- Presets and blocks ---------- */
const KINDS = {
  letter: ["Letter"], moment: ["Moment", "photo", "text"], note: ["Note", "text"], prayer: ["Prayer", "quote", "text"],
  gratitude: ["Gratitude", "heading", "lines"], memory: ["Memory", "photo", "text", "sign"]
};
const BLOCKS = {
  text: "Text", lines: "Single lines", heading: "Heading", quote: "Scripture or quote",
  photo: "Photo", video: "Video", audio: "Voice note", sign: "Sign-off"
};
const MEDIA = { photo: "image/*", video: "video/*", audio: "audio/*" };
const block = type => ({ type, words: "", ...(type === "quote" ? { ref: "" } : {}), ...(MEDIA[type] ? { file: null, caption: "" } : {}) });
const page = () => ({ icon: "heart", title: "", words: "", alone: false });
const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);       // the date in East Africa
function fresh() {
  let kiss = ""; try { kiss = localStorage.getItem("journal.kiss") || ""; } catch (e) {}
  return { id: hex(8), date: today(), time: "", kind: "note", title: "", blocks: KINDS.note.slice(1).map(block),
           letter: { pages: [page()], sign: "Forever yours, ロイ & シク", kiss, portrait: null } };
}
const blank = b => !b.words.trim() && !(b.ref || "").trim() && !(b.caption || "").trim() && !b.file;
const hasWriting = d => !!d.title.trim() || d.blocks.some(b => !blank(b)) || d.letter.pages.some(p => p.title.trim() || p.words.trim()) || !!d.letter.portrait;
const split = text => text.split(/\n+/).map(s => s.trim()).filter(Boolean);

export async function open(sub) {
  await load();
  if (sub === "letter" && ready) return c.letter.show(ready.entry, { date: ready.entry.date, back: "#/write/ready", backLabel: "Back to publish" });
  if (sub === "ready" && ready) return readyScreen();
  if (sub !== "new") { location.hash = "#/write/new"; return; }
  if (!draft) draft = fresh();
  editor();
}

// Opens a published entry for editing. It becomes the draft, under its own id, so publishing replaces it.
// Refused (false) while another draft holds unpublished writing: that is never overwritten.
export async function edit(e, id) {
  await load();
  if (draft && hasWriting(draft) && draft.id !== id) return false;
  const have = (m, name) => ({ kept: true, file: m.file, mime: m.mime, name, size: 0 });
  const d = fresh();
  Object.assign(d, { id, editing: true, date: e.date, time: e.time || "", kind: e.kind, title: e.title });
  if (e.pages) {
    const last = e.pages[e.pages.length - 1];
    d.blocks = [];
    d.letter = { pages: e.pages.map(p => ({ icon: p.icon || "", title: p.title || "", words: p.paras.map(s => s.join(" ")).join("\n"), alone: !!p.lines })),
                 sign: last.sign || "", kiss: last.kiss || "", portrait: e.portrait ? have(e.portrait, "The video already in the letter") : null };
  } else d.blocks = e.blocks.map(b =>
      b.type === "text" ? { type: "text", words: b.paras.join("\n") }
    : b.type === "lines" ? { type: "lines", words: b.lines.join("\n") }
    : b.type === "quote" ? { type: "quote", words: b.text, ref: b.ref || "" }
    : MEDIA[b.type] ? { type: b.type, words: "", file: have(b, `The ${BLOCKS[b.type].toLowerCase()} already in the entry`), caption: b.caption || b.title || "" }
    : { type: b.type, words: b.text });
  draft = d;
  await save();
  return true;
}

/* ---------- The editor ---------- */
const acts = (n, i) => `<span class="bk-acts">` +
  `<button type="button" data-do="up"${i === 0 ? " disabled" : ""}>Up</button>` +
  `<button type="button" data-do="down"${i === n - 1 ? " disabled" : ""}>Down</button>` +
  `<button type="button" data-do="del">Remove</button></span>`;
const fileRow = f => f ? `<div class="frow"><b>${c.esc(f.name)}</b><span>${f.kept ? "kept" : size(f.size)}</span></div>` : "";

function blockHTML(b, i, n) {
  const name = BLOCKS[b.type], id = "eB" + i;
  let body;
  if (b.type === "heading" || b.type === "sign") body = `<input class="fi" type="text" maxlength="120" data-f="words" aria-label="${name}" value="${c.esc(b.words)}">`;
  else if (MEDIA[b.type]) body =
    `<label class="act" for="${id}"><span>${b.file ? "Choose a different one" : "Choose the " + name.toLowerCase()}</span><span aria-hidden="true">→</span></label>` +
    `<input class="vh" id="${id}" type="file" accept="${MEDIA[b.type]}" data-f="file">${fileRow(b.file)}` +
    `<label class="fl" for="${id}c">${b.type === "audio" ? "Title" : "Caption"} <span>(optional)</span></label>` +
    `<input class="fi" id="${id}c" type="text" maxlength="160" data-f="caption" value="${c.esc(b.caption)}">`;
  else body = `<textarea class="fi" rows="3" data-f="words" aria-label="${name}">${c.esc(b.words)}</textarea>` +
    (b.type === "lines" ? `<p class="hint">One line each. Each is given its own moment.</p>` : "") +
    (b.type === "quote" ? `<label class="fl" for="${id}r">Reference <span>(optional)</span></label>` +
      `<input class="fi" id="${id}r" type="text" maxlength="120" data-f="ref" value="${c.esc(b.ref)}">` : "");
  return `<div class="bk" data-i="${i}"><div class="bk-top"><span class="bk-name">${name}</span>${acts(n, i)}</div>${body}</div>`;
}
function pageHTML(p, i, n) {
  const id = "eP" + i;
  return `<div class="bk" data-i="${i}"><div class="bk-top"><span class="bk-name">Page ${i + 1}</span>${acts(n, i)}</div>` +
    `<label class="fl" for="${id}i">Icon</label><select class="fi" id="${id}i" data-f="icon">` +
      `<option value="">None</option>${c.letter.icons.map(k => `<option value="${k}"${p.icon === k ? " selected" : ""}>${k[0].toUpperCase() + k.slice(1)}</option>`).join("")}</select>` +
    `<label class="fl" for="${id}t">Opening line <span>(optional)</span></label>` +
    `<input class="fi" id="${id}t" type="text" maxlength="120" data-f="title" value="${c.esc(p.title)}">` +
    `<label class="fl" for="${id}w">Words</label><textarea class="fi" id="${id}w" rows="4" data-f="words">${c.esc(p.words)}</textarea>` +
    `<label class="ck"><input type="checkbox" data-f="alone"${p.alone ? " checked" : ""}><span>Show each line alone, one at a time</span></label></div>`;
}

function body() {
  const L = draft.letter;
  if (draft.kind !== "letter") return `
    <div class="gs"><div class="gutter-label" aria-hidden="true">Entry</div><div class="col">
      <div id="eBlocks">${draft.blocks.map((b, i) => blockHTML(b, i, draft.blocks.length)).join("")}</div>
      <p class="fl">Add</p>
      <div class="chips" id="eAdd">${Object.keys(BLOCKS).map(t => `<button type="button" class="chip" data-add="${t}">${BLOCKS[t]}</button>`).join("")}</div>
    </div></div>`;
  return `
    <div class="gs"><div class="gutter-label" aria-hidden="true">Pages</div><div class="col">
      <p class="hint first">The letter opens from its envelope, one page at a time.</p>
      <div id="ePages">${L.pages.map((p, i) => pageHTML(p, i, L.pages.length)).join("")}</div>
      <button class="act" id="ePage" type="button"><span>Add a page</span><span aria-hidden="true">→</span></button>
    </div></div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Ending</div><div class="col">
      <label class="fl" for="eSign">Sign-off, on the last page</label>
      <input class="fi" id="eSign" type="text" maxlength="80" value="${c.esc(L.sign)}">
      <label class="fl" for="eKiss">WhatsApp number for “Send ${c.me()} a kiss” <span>(optional)</span></label>
      <input class="fi" id="eKiss" type="tel" inputmode="tel" maxlength="20" value="${c.esc(L.kiss)}">
      <p class="hint">With the country code, digits only. It is locked inside the letter.</p>
      <label class="act" for="ePortrait"><span>${L.portrait ? "Choose a different video" : "Add a looping video above the pages"}</span><span aria-hidden="true">→</span></label>
      <input class="vh" id="ePortrait" type="file" accept="video/*">
      <div id="ePortraitRow">${L.portrait ? `<div class="frow"><b>${c.esc(L.portrait.name)}</b><span>${L.portrait.kept ? "kept" : size(L.portrait.size)}</span><button type="button" id="ePortraitOff">Remove</button></div>` : ""}</div>
    </div></div>`;
}

function editor() {
  const p = c.parse(draft.date || today());
  c.$("write").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${c.pad(p.d)}</div>
      <p class="eyebrow">Write</p>
      <h1>${draft.editing ? "Edit entry" : "New entry"}</h1>
      <p class="status" id="eSaved" role="status">${canSave ? "Saved on this phone as you write." : "This browser cannot save drafts. Keep this page open until you publish."}</p>
    </div>
    <form class="wform" id="eForm" autocomplete="off" novalidate>
      <div class="gs"><div class="gutter-label" aria-hidden="true">When</div><div class="col">
        <label class="fl" for="eDate">Date</label>
        <input class="fi has" id="eDate" type="date" value="${draft.date}">
        <label class="fl" for="eTime">Opens at <span>(optional)</span></label>
        <input class="fi" id="eTime" type="time" value="${draft.time}">
        <p class="empty when" id="eWhen"></p>
      </div></div>
      <div class="gs"><div class="gutter-label" aria-hidden="true">Kind</div><div class="col">
        <div class="chips" id="eKinds" role="group" aria-label="Kind of entry">${Object.keys(KINDS).map(k =>
          `<button type="button" class="chip${draft.kind === k ? " on" : ""}" data-kind="${k}" aria-pressed="${draft.kind === k}">${KINDS[k][0]}</button>`).join("")}</div>
        <label class="fl" for="eTitle">Title</label>
        <input class="fi" id="eTitle" type="text" maxlength="80" value="${c.esc(draft.title)}">
      </div></div>
      <div id="eBody">${body()}</div>
      <div class="gs"><div class="gutter-label" aria-hidden="true"></div><div class="col"><p class="gate-msg" id="eMsg" role="status"></p></div></div>
      <button class="cta" id="eGo" type="submit"><span>Preview</span><span aria-hidden="true">→</span></button>
      <div class="gs"><div class="gutter-label" aria-hidden="true">Draft</div><div class="col">
        <button class="act" id="eDrop" type="button"><span>${draft.editing ? "Discard these changes" : "Discard this draft"}</span><span aria-hidden="true">×</span></button>
      </div></div>
    </form>`;
  c.show("write");
  const $ = c.$, form = $("eForm");
  const say = (text, bad) => { $("eMsg").className = "gate-msg" + (bad ? " bad" : ""); $("eMsg").textContent = text; };
  const grow = () => form.querySelectorAll("textarea").forEach(t => { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; });
  const marks = () => {
    form.querySelectorAll("input.fi:not([type=date]), textarea.fi").forEach(el => el.classList.toggle("has", !!el.value));
    $("eWhen").textContent = whenLine(draft);
  };
  const redraw = () => { $("eBody").innerHTML = body(); grow(); marks(); };
  const list = () => draft.kind === "letter" ? draft.letter.pages : draft.blocks;
  const where = el => { const bk = el.closest(".bk"); return bk ? list()[+bk.dataset.i] : null; };

  // Typing: straight into the draft. The screen is not re-drawn, so the cursor stays where it is.
  form.addEventListener("input", e => {
    const el = e.target, f = el.dataset.f, item = f && where(el);
    if (item && f !== "file") item[f] = el.type === "checkbox" ? el.checked : el.value;
    else if (el.id === "eDate") draft.date = el.value;
    else if (el.id === "eTime") draft.time = el.value;
    else if (el.id === "eTitle") draft.title = el.value;
    else if (el.id === "eSign") draft.letter.sign = el.value;
    else if (el.id === "eKiss") { draft.letter.kiss = el.value.replace(/[^\d+]/g, ""); try { localStorage.setItem("journal.kiss", draft.letter.kiss); } catch (x) {} }
    else return;
    if (el.tagName === "TEXTAREA") { el.style.height = "auto"; el.style.height = el.scrollHeight + 2 + "px"; }
    marks(); touch();
  });
  // Choosing a file.
  form.addEventListener("change", e => {
    const el = e.target;
    if (el.type !== "file") return;
    const file = el.files[0]; el.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) return say(`${file.name} is ${size(file.size)}. The largest a file can be is ${size(MAX_BYTES)}.`, true);
    if (el.id === "ePortrait") draft.letter.portrait = file; else where(el).file = file;
    say(""); redraw(); touch();
  });
  // Adding, moving, removing. Only what is in the draft is drawn again, so nothing typed is lost.
  form.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b || b.id === "eDrop" || !draft) return;      // discarding is handled on its own button
    const items = list(), bk = b.closest(".bk"), i = bk ? +bk.dataset.i : -1;
    if (b.dataset.kind) {
      draft.kind = b.dataset.kind;
      if (draft.kind !== "letter" && draft.blocks.every(blank)) draft.blocks = KINDS[draft.kind].slice(1).map(block);
      $("eKinds").querySelectorAll(".chip").forEach(k => { const on = k.dataset.kind === draft.kind; k.classList.toggle("on", on); k.setAttribute("aria-pressed", on); });
    } else if (b.dataset.add) draft.blocks.push(block(b.dataset.add));
    else if (b.id === "ePage") draft.letter.pages.push(page());
    else if (b.id === "ePortraitOff") draft.letter.portrait = null;
    else if (b.dataset.do === "up" && i > 0) items.splice(i - 1, 0, items.splice(i, 1)[0]);
    else if (b.dataset.do === "down" && i < items.length - 1) items.splice(i + 1, 0, items.splice(i, 1)[0]);
    else if (b.dataset.do === "del") {
      const item = items[i], empty = draft.kind === "letter" ? !item.title.trim() && !item.words.trim() : blank(item);
      if (!empty && b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to remove"; return; }   // written words are not removed on one tap
      items.splice(i, 1);
      if (draft.kind === "letter" && !items.length) items.push(page());
    } else return;
    say(""); redraw(); touch();
    if (b.dataset.add || b.id === "ePage") { const last = form.querySelectorAll(".bk"); const el = last[last.length - 1]; if (el) el.scrollIntoView({ block: "center", behavior: "smooth" }); }
  });
  $("eDrop").onclick = async e => {
    const b = e.currentTarget;
    if (hasWriting(draft) && b.dataset.sure !== "1") { b.dataset.sure = "1"; b.firstChild.textContent = draft.editing ? "Tap again to drop these changes. The entry stays as it is." : "Tap again to discard everything written here"; return; }
    clearTimeout(timer); timer = 0; draft = null; ready = null;
    try { await tx("readwrite", s => s.delete("write")); } catch (x) {}
    location.hash = "#/write";
  };
  form.onsubmit = async ev => {
    ev.preventDefault();
    const btn = $("eGo");
    if (btn.disabled) return;
    const problem = check();
    if (problem) return say(problem, true);
    btn.disabled = true; btn.firstChild.textContent = "Preparing…"; say("");
    try {
      await save();
      const made = await prepare();
      if (draft.kind === "letter") { ready = made; location.hash = "#/write/ready"; }
      else c.preview({ date: made.entry.date, time: made.entry.time, kind: made.entry.kind }, made.entry,
        { back: editor, go: () => publish(made, draft.id, previewUI(), finished), note: `This is how ${c.them()} will see it. ` + whenLine(draft) });
    } catch (e) { say(e.message === "photo" ? "One of the photos could not be read on this phone." : "A file could not be read. Try choosing it again.", true); }
    finally { btn.disabled = false; btn.firstChild.textContent = "Preview"; }
  };
  grow(); marks();
}

/* ---------- From the draft to an entry ---------- */
function check() {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return "Choose a date.";
  if (!draft.title.trim()) return "Give it a title.";
  if (draft.kind === "letter") return draft.letter.pages.some(p => p.words.trim()) ? "" : "Write at least one page.";
  const used = draft.blocks.filter(b => !blank(b));
  if (!used.length) return "Write something, or add a photo, video or voice note.";
  const lost = used.find(b => MEDIA[b.type] && !b.file);
  return lost ? `Choose the ${BLOCKS[lost.type].toLowerCase()} for “${lost.caption.trim()}”, or remove that block.` : "";
}
async function prepare() {
  const parts = [], kept = [];
  const keep = async (file, kind) => {
    if (file.kept) { kept.push(file.file); return { file: file.file, mime: file.mime }; }      // already in the journal: nothing to upload
    const got = kind === "photo" ? await photo(file) : { bytes: await file.arrayBuffer(), mime: file.type || (kind === "video" ? "video/mp4" : "audio/mpeg") };
    const part = { ...got, name: hex(12) + ".sealed" };
    parts.push(part); c.store.hold(part.name, part.bytes);
    return { file: part.name, mime: part.mime };
  };
  const base = { date: draft.date, ...(draft.time ? { time: draft.time } : {}), kind: draft.kind, title: draft.title.trim() };
  if (draft.kind === "letter") {
    const L = draft.letter;
    const pages = L.pages.filter(p => p.words.trim() || p.title.trim()).map(p => ({
      ...(p.icon ? { icon: p.icon } : {}), ...(p.title.trim() ? { title: p.title.trim() } : {}), ...(p.alone ? { lines: true } : {}),
      paras: split(p.words).map(s => [s]) }));
    const last = pages[pages.length - 1];
    if (L.sign.trim()) { last.sign = L.sign.trim(); if (/^\+?\d{8,15}$/.test(L.kiss)) last.kiss = L.kiss.replace("+", ""); }
    last.hearts = true;
    return { entry: { ...base, summary: `A private letter from ${c.me()}`, made: "composer", ...(L.portrait ? { portrait: await keep(L.portrait, "video") } : {}), pages }, parts, kept };
  }
  const blocks = [];
  for (const b of draft.blocks.filter(b => !blank(b))) {
    if (b.type === "text") blocks.push({ type: "text", paras: split(b.words) });
    else if (b.type === "lines") blocks.push({ type: "lines", lines: split(b.words) });
    else if (b.type === "heading" || b.type === "sign") blocks.push({ type: b.type, text: b.words.trim() });
    else if (b.type === "quote") blocks.push({ type: "quote", text: split(b.words).join(" "), ...(b.ref.trim() ? { ref: b.ref.trim() } : {}) });
    else blocks.push({ type: b.type, ...(await keep(b.file, b.type)), ...(b.caption.trim() ? { [b.type === "audio" ? "title" : "caption"]: b.caption.trim() } : {}) });
  }
  const first = draft.blocks.find(b => (b.type === "text" || b.type === "quote" || b.type === "lines") && b.words.trim());
  return { entry: { ...base, summary: first ? split(first.words).join(" ").slice(0, 120) : "", made: "composer", blocks }, parts, kept };
}
// Once it is in the journal, the draft has done its work.
async function finished() {
  draft = null; ready = null;
  try { await tx("readwrite", s => s.delete("write")); } catch (e) {}
  return { label: "Write another", go: () => { if (location.hash === "#/write/new") open("new"); else location.hash = "#/write/new"; } };
}

/* ---------- A letter: read it through, then publish ---------- */
function readyScreen() {
  const e = ready.entry;
  c.$("write").innerHTML = `
    <div class="page-head">
      <p class="eyebrow">Letter</p>
      <h1>${c.esc(e.title)}</h1>
      <p class="status">${e.pages.length === 1 ? "1 page" : e.pages.length + " pages"}${e.portrait ? ", with a video" : ""}</p>
    </div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Ready</div><div class="col">
      <a class="act" href="#/write/letter"><span>Read it as ${c.them()} will</span><span aria-hidden="true">→</span></a>
      <a class="act" id="rBack" href="#/write/new"><span>Edit</span><span aria-hidden="true">→</span></a>
    </div></div>
    <div class="pv">
      <p class="empty" id="rNote">${c.esc(whenLine(e))}</p>
      <div class="prog" id="rProg" hidden><i></i></div>
      <button class="cta" id="rGo" type="button"><span id="rLabel">Publish</span><span aria-hidden="true">→</span></button>
    </div>`;
  c.show("write");
  const ui = { go: c.$("rGo"), back: c.$("rBack"), label: c.$("rLabel"), note: c.$("rNote"), bar: c.$("rProg") };
  ui.go.onclick = () => publish(ready, draft.id, ui, finished);
}
