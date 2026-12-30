// What is already in the journal: change its title, date or time, edit what was
// written on the phone, move it to the bin or put it back, and download a copy
// of everything. Loaded only for the writer.
//
// The writer's side lists this writer's own entries, sealed ones too, and of the
// other writer's only what has opened. Their titles are unlocked here, on the
// phone, with the same key the reader uses.

let c, call, send, hex, b64, composer, all = null;
export const use = (ctx, lent) => { c = ctx; ({ call, send, hex, b64, composer } = lent); };

const ZONE = "+03:00";
const text = buf => new TextDecoder().decode(buf), bytesOf = s => new TextEncoder().encode(s);
const KIND = { letter: "Letter", moment: "Moment", note: "Note", prayer: "Prayer", gratitude: "Gratitude", memory: "Memory", video: "Video", voice: "Voice note", pdf: "PDF", page: "Page" };
const day = ms => { const d = new Date(ms + 3 * 3600e3); return `${d.getUTCDate()} ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][d.getUTCMonth()]}`; };

// "30 December, 7:42 am", in East Africa Time.
const when = ms => { const d = new Date(ms + 3 * 3600e3), h = d.getUTCHours(); return `${day(ms)}, ${h % 12 || 12}:${c.pad(d.getUTCMinutes())} ${h < 12 ? "am" : "pm"}`; };
// A read by name comes from the other one's signed-in phone; one without a name from any phone that holds the passcode.
const readLine = e => { const r = all.reads[e.id] || {}; return r.named ? `Read by ${c.PEOPLE[r.named.who]} ${when(r.named.opened)}` : r.opened ? `Opened ${when(r.opened)}, not signed in` : "Not read yet"; };
function readBox(item) {
  const r = all.reads[item.id] || {}, n = r.named, letter = item.kind === "letter";
  const last = t => !letter ? "" : t ? `<p class="readline"><b>Reached the last page</b>${when(t)}</p>` : `<p class="empty">The last page has not been reached yet.</p>`;
  return (!n && !r.opened ? `<p class="empty">Not read yet.</p>` : "") +
    (n ? `<p class="readline"><b>First opened by ${c.PEOPLE[n.who]}</b>${when(n.opened)}</p>` + last(n.finished) : "") +
    (r.opened ? `<p class="readline"><b>First opened without a sign-in</b>${when(r.opened)}</p>` + last(r.finished) +
                `<p class="empty">A phone that has the passcode but is not signed in. It cannot say whose it is.</p>` : "") +
    `<p class="empty">East Africa Time. Your own reading on a phone signed in as you is not counted.</p>`;
}
async function load() {
  const got = await call("/all");
  const open = async e => ({ ...e, ...JSON.parse(text(await c.store.unseal(Uint8Array.from(atob(e.meta), ch => ch.charCodeAt(0)).buffer))) });
  all = { entries: await Promise.all(got.entries.map(open)), bin: await Promise.all(got.bin.map(open)), days: got.days, reads: got.reads || {},
          theirs: await Promise.all((got.theirs || []).map(open)) };
  if (got.who) try { localStorage.setItem(c.WHO, got.who); } catch (e) {}
}
// A locked file, fetched through the writer's side and unlocked here.
async function fetchFiles(names, each) {
  for (let i = 0; i < names.length; i += 40) {
    const { urls } = await call("/links", { names: names.slice(i, i + 40) });
    for (const name of names.slice(i, i + 40)) {
      const r = await fetch(urls[name]);
      if (!r.ok) throw new Error("missing");
      await each(name, await c.store.unseal(await r.arrayBuffer()));
    }
  }
}
const one = async name => { let out; await fetchFiles([name], (n, buf) => { out = buf; }); return out; };
const failed = e => e.message === "writer" ? "You have been signed out as the writer. Sign in again." : "That did not go through. Check the connection and try again.";

export async function open(id) {
  try { await load(); }      // always fresh: an entry republished from the editor has new files
  catch (e) { if (e.message === "writer") { location.hash = "#/writer"; return; } return trouble(); }
  if (id) { const item = all.entries.find(e => e.id === id); if (item) return detail(item); location.hash = "#/write/manage"; return; }
  list();
}
function trouble() {
  c.$("write").innerHTML = `<div class="page-head"><p class="eyebrow">Write</p><h1>Manage</h1><p class="status">The journal could not be reached.</p></div>
    <div class="gs"><div class="gutter-label"></div><div class="col"><button class="act" id="mRetry" type="button"><span>Try again</span><span aria-hidden="true">→</span></button></div></div>`;
  c.show("write");
  c.$("mRetry").onclick = () => open();
}

/* ---------- Everything that is published ---------- */
function list() {
  const now = Date.now(), items = [...all.entries].reverse();
  const row = e => { const p = c.parse(e.date); return `<a class="row" href="#/write/manage/${e.id}"><span class="n">${p.d}</span><span class="t"><b>${c.esc(e.title)}</b>` +
    `<span>${KIND[e.kind] || "Entry"} · ${e.opens > now ? `sealed until ${day(e.opens)}${c.atTime(e)}` : readLine(e)}</span></span><span class="go" aria-hidden="true">→</span></a>`; };
  const binRow = e => `<div class="binrow"><span class="t"><b>${c.esc(e.title)}</b><span>${c.esc(c.longDate(e.date))}. Removed for good on ${day(e.binned + all.days * 86400e3)}.</span></span>` +
    `<button type="button" data-back="${e.id}">Put back</button></div>`;
  c.$("write").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${c.pad(items.length)}</div>
      <p class="eyebrow">Write</p>
      <h1>Manage</h1>
      <p class="status">${items.length === 1 ? "1 entry" : items.length + " entries"} of yours in the journal</p>
    </div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Entries</div><div class="col">
      ${items.length ? `<div class="rows">${items.map(row).join("")}</div>` : `<p class="empty">You have not published anything yet.</p>`}
      <p class="empty">${c.them()}'s entries are ${c.them()}'s to manage.</p>
    </div></div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Bin</div><div class="col">
      ${all.bin.length ? all.bin.map(binRow).join("") : `<p class="empty">The bin is empty. A deleted entry waits here for ${all.days} days before it is removed for good.</p>`}
      <p class="gate-msg" id="mBinMsg" role="status"></p>
    </div></div>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Copy</div><div class="col">
      <button class="act" id="mAll" type="button"><span>Download everything</span><span aria-hidden="true">→</span></button>
      <p class="empty" id="mAllNote">One zip file with every entry unlocked, yours and ${c.them()}'s: its words and its photos, video and recordings. What ${c.them()} has sealed for later is left out. Keep it somewhere safe; anyone who has it can read it.</p>
      <div class="prog" id="mAllProg" hidden><i></i></div>
    </div></div>
    <div class="gs"><div class="gutter-label" aria-hidden="true"></div><div class="col">
      <a class="act" href="#/write"><span>Back to Write</span><span aria-hidden="true">→</span></a>
    </div></div>`;
  c.show("write");
  c.$("write").querySelectorAll("[data-back]").forEach(b => b.onclick = async () => {
    if (b.disabled) return;
    b.disabled = true; b.textContent = "Putting back…";
    try { await call("/restore", { id: b.dataset.back }); await load(); await c.store.refresh().catch(() => {}); list(); }
    catch (e) { b.disabled = false; b.textContent = "Put back"; c.$("mBinMsg").className = "gate-msg bad"; c.$("mBinMsg").textContent = failed(e); }
  });
  c.$("mAll").onclick = download;
}

/* ---------- One entry ---------- */
function detail(item) {
  const p = c.parse(item.date), sealed = item.opens > Date.now();
  c.$("write").innerHTML = `
    <div class="page-head">
      <div class="hero" aria-hidden="true">${c.pad(p.d)}</div>
      <p class="eyebrow">${KIND[item.kind] || "Entry"}</p>
      <h1>${c.esc(item.title)}</h1>
      <p class="status">${sealed ? `Sealed until ${c.longDate(item.date)}${c.atTime(item)}` : `${c.them()} can open it`}</p>
    </div>
    ${sealed ? "" : `<div class="gs"><div class="gutter-label" aria-hidden="true">Read</div><div class="col" id="mRead">${readBox(item)}</div></div>`}
    <form class="wform" id="mForm" autocomplete="off" novalidate>
      <div class="gs"><div class="gutter-label" aria-hidden="true">Details</div><div class="col">
        <label class="fl" for="mTitle">Title</label>
        <input class="fi has" id="mTitle" type="text" maxlength="80" value="${c.esc(item.title)}">
        <label class="fl" for="mDate">Date</label>
        <input class="fi has" id="mDate" type="date" value="${item.date}">
        <label class="fl" for="mTime">Opens at <span>(optional)</span></label>
        <input class="fi${item.time ? " has" : ""}" id="mTime" type="time" value="${item.time || ""}">
        <p class="empty when">Times are East Africa Time. A date and time still to come seals the entry until then.</p>
        <p class="gate-msg" id="mMsg" role="status"></p>
      </div></div>
      <button class="cta" id="mSave" type="submit"><span>Save changes</span><span aria-hidden="true">→</span></button>
    </form>
    <div class="gs"><div class="gutter-label" aria-hidden="true">Entry</div><div class="col">
      <button class="act" id="mWords" type="button"><span>Edit the words and photos</span><span aria-hidden="true">→</span></button>
      <p class="empty" id="mWordsNote">Opens it in the editor. Nothing changes in the journal until you publish again.</p>
      ${sealed ? "" : `<a class="act" href="#/e/${item.id}"><span>Open the entry</span><span aria-hidden="true">→</span></a>`}
      <button class="act" id="mBin" type="button"><span>Move to the bin</span><span aria-hidden="true">×</span></button>
      <p class="empty">${c.them()} stops seeing it at once. It can be put back for ${all.days} days.</p>
      <a class="act" href="#/write/manage"><span>Back to all entries</span><span aria-hidden="true">→</span></a>
    </div></div>`;
  c.show("write");
  const $ = c.$, say = (t, bad) => { $("mMsg").className = "gate-msg" + (bad ? " bad" : ""); $("mMsg").textContent = t; };
  $("mForm").oninput = () => { $("mTime").classList.toggle("has", !!$("mTime").value); say(""); };

  $("mForm").onsubmit = async ev => {
    ev.preventDefault();
    const btn = $("mSave"), title = $("mTitle").value.trim(), date = $("mDate").value, time = $("mTime").value;
    if (btn.disabled) return;
    if (!title) return say("Give it a title.", true);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00" + ZONE))) return say("Choose a date.", true);
    if (title === item.title && date === item.date && time === (item.time || "")) return say("Nothing has changed.");
    btn.disabled = true; btn.firstChild.textContent = "Saving…";
    try {
      // The title and date are also written inside the locked entry, so it is unlocked, changed and locked again here.
      const e = JSON.parse(text(await one(item.file)));
      e.title = title; e.date = date;
      if (time) e.time = time; else delete e.time;
      const page = { name: hex(12) + ".sealed", bytes: await c.store.seal(bytesOf(JSON.stringify(e))) };
      const meta = b64(await c.store.seal(bytesOf(JSON.stringify({ kind: e.kind, title, summary: e.summary || "" }))));
      const { urls } = await call("/uploads", { files: [{ name: page.name, size: page.bytes.length }] });
      await send(urls[page.name], page.bytes, () => {});
      await call("/entry", { id: item.id, date, ...(time ? { time } : {}), meta, file: page.name, media: item.media });
      await load(); await c.store.refresh().catch(() => {});
      detail(all.entries.find(x => x.id === item.id));
      c.$("mMsg").textContent = "Saved.";
    } catch (e) { btn.disabled = false; btn.firstChild.textContent = "Save changes"; say(failed(e), true); }
  };

  $("mWords").onclick = async () => {
    const b = $("mWords"), note = $("mWordsNote");
    if (b.disabled) return;
    b.disabled = true;
    try {
      const e = JSON.parse(text(await one(item.file)));
      if (e.made !== "composer") { note.textContent = e.made === "upload"
        ? "This entry is a finished file you uploaded, so there are no words to edit. Its title, date and time can be changed above; to change the file, upload it again as a new entry and bin this one."
        : "This entry was made on the Mac, with parts the phone's editor does not have. Its title, date and time can be changed above; the rest is changed on the Mac."; return; }
      if (await (await composer()).edit(e, item.id)) location.hash = "#/write/new";
      else note.textContent = "You have an unpublished draft. Publish or discard it first, then come back to edit this entry.";
    } catch (e) { note.textContent = failed(e); }
    finally { b.disabled = false; }
  };

  $("mBin").onclick = async () => {
    const b = $("mBin");
    if (b.disabled) return;
    if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.firstChild.textContent = "Tap again to move it to the bin"; return; }
    b.disabled = true; b.firstChild.textContent = "Moving…";
    try { await call("/delete", { id: item.id }); await load(); await c.store.refresh().catch(() => {}); location.hash = "#/write/manage"; }
    catch (e) { b.disabled = false; b.firstChild.textContent = "Move to the bin"; delete b.dataset.sure; say(failed(e), true); }
  };
}

/* ---------- Download everything ---------- */
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
              "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/wav": "wav", "audio/aac": "aac", "application/pdf": "pdf", "text/html": "html" };
const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let v = n; for (let k = 0; k < 8; k++) v = v & 1 ? 0xEDB88320 ^ (v >>> 1) : v >>> 1; t[n] = v >>> 0; } return t; })();
function crc32(u8) { let v = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) v = TABLE[(v ^ u8[i]) & 255] ^ (v >>> 8); return (v ^ 0xFFFFFFFF) >>> 0; }
// A plain zip, files stored as they are: photos and video do not shrink further anyway.
function zipper() {
  const parts = [], central = [];
  let offset = 0, count = 0;
  return {
    add(path, data) {
      const name = bytesOf(path), crc = crc32(data), n = data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(12, 0x21, true);
      h.setUint32(14, crc, true); h.setUint32(18, n, true); h.setUint32(22, n, true); h.setUint16(26, name.length, true);
      parts.push(new Blob([h.buffer, name, data]));
      const d = new DataView(new ArrayBuffer(46));
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x0800, true); d.setUint16(14, 0x21, true);
      d.setUint32(16, crc, true); d.setUint32(20, n, true); d.setUint32(24, n, true); d.setUint16(28, name.length, true); d.setUint32(42, offset, true);
      central.push(d.buffer, name);
      offset += 30 + name.length + n; count++;
    },
    blob() {
      const size = central.reduce((s, p) => s + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
      return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
    }
  };
}
// Every { file, mime } in an entry, wherever it sits.
function mediaIn(node, found = []) {
  if (Array.isArray(node)) node.forEach(n => mediaIn(n, found));
  else if (node && typeof node === "object") {
    if (typeof node.file === "string" && typeof node.mime === "string") found.push(node);
    Object.values(node).forEach(v => mediaIn(v, found));
  }
  return found;
}
async function download() {
  const btn = c.$("mAll"), note = c.$("mAllNote"), bar = c.$("mAllProg");
  if (btn.disabled) return;
  const say = (t, bad) => { note.className = "empty" + (bad ? " bad" : ""); note.textContent = t; };
  btn.disabled = true; bar.hidden = false; bar.firstChild.style.transform = "scaleX(0)";
  try {
    await load();
    const zip = zipper(), stamp = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), root = `journal-${stamp}/`;
    const everything = [...all.entries, ...all.theirs].sort((a, b) => a.opens - b.opens || a.id.localeCompare(b.id));
    const total = everything.reduce((n, e) => n + 1 + e.media.length, 0), used = new Set();
    let done = 0;
    const tick = () => { done++; bar.firstChild.style.transform = `scaleX(${Math.min(1, done / total)})`; say(`Collecting… ${done} of ${total} files`); };
    for (const item of everything) {
      const e = JSON.parse(text(await one(item.file)));
      tick();
      let folder = `${item.date}-${e.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "entry"}`;
      if (used.has(folder)) folder += "-" + item.id.slice(0, 6);
      used.add(folder);
      const names = new Map();
      for (const m of mediaIn(e)) {
        if (!names.has(m.file)) {
          const name = `${names.size + 1}.${EXT[m.mime] || "bin"}`;
          names.set(m.file, name);
          zip.add(`${root}${folder}/${name}`, new Uint8Array(await one(m.file)));
          tick();
        }
        m.src = names.get(m.file); delete m.file; delete m.mime;
      }
      zip.add(`${root}${folder}/entry.json`, bytesOf(JSON.stringify(e, null, 1)));
    }
    zip.add(root + "README.txt", bytesOf(`Roy & Ciku's journal, downloaded ${stamp}.\n\nEverything here is unlocked: anyone who has this folder can read it.\n\n` +
      `Each folder is one entry: entry.json holds its words, and the numbered files beside it are its photos, video and recordings.\n` +
      `The folders are in the same shape as journal/private/entries on the Mac.\nEntries in the bin are not included, nor anything the other of you has sealed for later.\n`));
    const blob = zip.blob(), a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `journal-${stamp}.zip` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    say(`Downloaded journal-${stamp}.zip: ${everything.length === 1 ? "1 entry" : everything.length + " entries"}, ${(blob.size / 1048576).toFixed(1)} MB. It is unlocked, so keep it somewhere safe.`);
  } catch (e) {
    say(e.message === "writer" ? "You have been signed out as the writer. Sign in again." : "The copy could not be finished. Check the connection and try again. On a phone, a very large journal may need the Mac instead.", true);
  } finally { btn.disabled = false; bar.hidden = true; }
}
