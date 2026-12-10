// =====================================================================
// BM Photo Club: page logic.
// All database/sign-in calls go through `data` (one file to swap later).
// =====================================================================
import * as data from "./data-supabase.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../config.js";

const MAX_NOTE = 280;
const MAX_NOTES_PER_PHOTO = 8;
const PAGE = 24;

// Capital first letter on every word ("the best is yet to come" -> "The Best Is Yet To Come"). Other letters stay as typed.
const titleCase = (s) => String(s || "").replace(/\s+/g, " ").trim().replace(/(^|[\s"\u201C\u2018(\-\/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

const $ = (id) => document.getElementById(id);
const statusEl = $("status"), grid = $("grid"), emptyEl = $("empty");

let user = null;            // { id, name, isAdmin } or null
let photos = [];            // loaded photos, newest first
let hasMore = false;
const cards = new Map();    // photoId -> card refs

const setStatus = (t) => { statusEl.textContent = t || ""; };
const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" }); } catch { return ""; } };
const nameFor = (userId, name) => (user && userId === user.id ? "You" : name || "A member");

const MESSAGES = {
  not_signed_in: "Sign in with Google first.",
  wrong_password: "Wrong password.",
  not_allowed: "You don't have permission to do that.",
  not_found: "That photo is no longer in the gallery.",
  daily_photo_limit: "You've reached today's limit of 20 photos. Try again tomorrow.",
  daily_note_limit: "You've reached today's limit of 100 notes. Try again tomorrow.",
  photo_note_limit: "This photo already has 8 notes, so its back is full.",
  too_large: "That photo is too large. Choose a smaller one.",
  unsupported_type: "That file type isn't supported. Choose a JPG, PNG or WebP photo.",
  network: "Couldn't reach the gallery. Check your connection and try again.",
  unknown: "Something went wrong. Try again.",
};
const msg = (e) => MESSAGES[e?.code] || MESSAGES.unknown;

// ---- Cards ------------------------------------------------------------
function makeCard(p) {
  const el = document.createElement("article");
  el.className = "card";
  el.innerHTML = `
    <div class="flip">
      <div class="face front">
        <button class="photo-btn" type="button" aria-label="Turn photo over"></button>
        <div class="meta">
          <p class="caption"></p>
          <div class="row">
            <span class="sq"></span>
            <span class="by"></span>
            <a class="full-link" target="_blank" rel="noopener">Full size</a>
          </div>
          <div class="row actions-row">
            <button class="link-btn flip-btn" type="button"></button>
            <span class="spacer"></span>
            <button class="link-btn danger remove-btn" type="button" hidden>Remove</button>
          </div>
          <form class="pw-form" hidden>
            <input type="password" class="pw-input" placeholder="Password to remove" aria-label="Password to remove this photo" autocomplete="off">
            <div class="pw-row">
              <span class="pw-err" role="alert"></span>
              <button class="link-btn quiet pw-cancel" type="button">Cancel</button>
              <button class="link-btn danger" type="submit">Remove photo</button>
            </div>
          </form>
        </div>
      </div>
      <div class="face back" inert>
        <div class="back-head">
          <span class="sq"></span>
          <button class="link-btn turn-btn" type="button">Turn over</button>
        </div>
        <blockquote><p class="line"></p><footer class="who"></footer></blockquote>
        <ol class="notes"></ol>
        <button class="btn note-open" type="button" hidden>Add note</button>
        <p class="full-note" hidden>The back of this photo is full (8 notes). Try another photo.</p>
        <div class="signin-note" hidden>
          <span>Sign in to add a note.</span>
          <button class="btn sign-in-btn" type="button">Sign in with Google</button>
        </div>
      </div>
    </div>`;

  const q = (s) => el.querySelector(s);
  const r = {
    el, p, notesLoaded: false, list: [],
    photoBtn: q(".photo-btn"), caption: q(".caption"), sqs: el.querySelectorAll(".sq"), by: q(".row .by"),
    full: q(".full-link"), flipBtn: q(".flip-btn"), removeBtn: q(".remove-btn"),
    front: q(".front"), back: q(".back"), turnBtn: q(".turn-btn"), line: q(".line"), who: q(".who"), notes: q(".notes"),
    form: q(".note-open"),
   signin: q(".signin-note"), fullNote: q(".full-note"),
  };
  r.line.id = "l-" + p.id;
  r.back.setAttribute("aria-labelledby", r.line.id);

  const img = document.createElement("img");
  img.loading = "lazy"; img.decoding = "async"; img.src = p.thumbUrl;
  img.addEventListener("error", () => {
    if (img.src !== p.imageUrl) { img.src = p.imageUrl; return; }
    r.photoBtn.textContent = "";
    const m = document.createElement("div"); m.className = "missing"; m.textContent = "This photo couldn't be loaded.";
    r.photoBtn.appendChild(m);
  });
  r.photoBtn.appendChild(img);
  r.img = img;

  // Flip
  const flip = async (on) => {
    el.classList.toggle("flipped", on);
    r.front.inert = on; r.back.inert = !on;
    if (on) {
      if (!r.notesLoaded) loadNotes(r);
      setTimeout(() => (!r.form.hidden ? r.form : r.turnBtn).focus({ preventScroll: true }), 350);
    } else setTimeout(() => r.flipBtn.focus({ preventScroll: true }), 350);
  };
  r.photoBtn.addEventListener("click", () => flip(true));
  r.flipBtn.addEventListener("click", () => flip(true));
  r.turnBtn.addEventListener("click", () => flip(false));
  el.addEventListener("keydown", (e) => { if (e.key === "Escape" && el.classList.contains("flipped")) flip(false); });
  q(".sign-in-btn").addEventListener("click", startSignIn);

  // Add note: opens the guide window
  r.form.addEventListener("click", () => openNote(r));

  // Remove photo (password checked by the database)
  const pwForm = q(".pw-form"), pwInput = q(".pw-input"), pwErr = q(".pw-err"), pwSubmit = pwForm.querySelector('button[type="submit"]');
  const closePw = () => { pwForm.hidden = true; pwInput.value = ""; pwErr.textContent = ""; r.removeBtn.hidden = false; r.removeBtn.focus({ preventScroll: true }); };
  r.removeBtn.addEventListener("click", () => { r.removeBtn.hidden = true; pwForm.hidden = false; pwErr.textContent = ""; pwInput.focus(); });
  q(".pw-cancel").addEventListener("click", closePw);
  pwInput.addEventListener("input", () => { pwErr.textContent = ""; });
  pwForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pwInput.value) { pwErr.textContent = "Enter the password."; return; }
    pwSubmit.disabled = true; pwSubmit.textContent = "Removing…";
    try {
      await data.removePhoto(r.p.id, pwInput.value);
      photos = photos.filter((x) => x.id !== r.p.id);
      cards.delete(r.p.id); el.remove();
      emptyEl.hidden = photos.length > 0;
      setStatus("Photo removed.");
    } catch (err) {
      pwErr.textContent = msg(err);
      pwSubmit.disabled = false; pwSubmit.textContent = "Remove photo";
      if (err.code === "wrong_password") pwInput.select();
    }
  });

  return r;
}

function updateCard(r) {
  const p = r.p;
  r.img.alt = p.caption || "Club photo";
  r.caption.textContent = p.caption;
  r.sqs.forEach((s) => { s.textContent = "No. " + p.seq; });
  const date = p.createdAt ? " · " + fmtDate(p.createdAt) : "";
  r.by.textContent = nameFor(p.userId, p.authorName) + date;
  r.full.href = p.imageUrl;
  r.line.textContent = "\u201C" + p.line + "\u201D";
  r.who.textContent = p.who + (p.source ? ", " + p.source : "");
  r.removeBtn.hidden = !(user && (user.id === p.userId || user.isAdmin));
  r.form.hidden = !user;
  r.signin.hidden = !!user;
  updateFlipLabel(r);
  if (r.notesLoaded) renderNotes(r);
}

function updateFlipLabel(r) {
  const n = r.notesLoaded ? r.list.length : r.p.noteCount;
  r.flipBtn.textContent = n ? (n === 1 ? "Read 1 note" : `Read ${n} notes`) : "Write on the back";
  const full = n >= MAX_NOTES_PER_PHOTO;
  r.form.hidden = !user || full;
  r.signin.hidden = !!user;
  r.fullNote.hidden = !(user && full);}

async function loadNotes(r) {
  r.notes.textContent = "";
  const li = document.createElement("li"); li.className = "none"; li.textContent = "Loading notes…";
  r.notes.appendChild(li);
  try {
    r.list = await data.listNotes(r.p.id);
    r.notesLoaded = true;
    renderNotes(r);
  } catch (err) { li.textContent = msg(err); }
}

function renderNotes(r) {
  const list = r.list || [];
  updateFlipLabel(r);
  r.notes.textContent = "";
  if (!list.length) {
    const li = document.createElement("li"); li.className = "none";
    li.textContent = "Nothing written yet. Be the first.";
    r.notes.appendChild(li);
  }
  for (const n of list) {
    const li = document.createElement("li");
    const t = document.createElement("span"); t.className = "text";
    t.append(n.who ? "\u201C" + n.text + "\u201D" : n.text);
    const sig = document.createElement("span"); sig.className = "sig";
    const who = document.createElement("span");
    who.textContent = (n.who ? "\u2014 " + n.who + (n.source ? ", " + n.source : "") + " \u00B7 added by " : "\u2014 ") + nameFor(n.userId, n.authorName);
    sig.appendChild(who);
    if (user && (n.userId === user.id || user.isAdmin)) {
      const del = document.createElement("button");
      del.type = "button"; del.className = "link-btn quiet"; del.textContent = "Delete";
      del.addEventListener("click", async () => {
        del.disabled = true;
        try {
          await data.deleteNote(n.id);
          r.list = r.list.filter((x) => x.id !== n.id);
          r.p.noteCount = Math.max(0, r.p.noteCount - 1);
          renderNotes(r);
        } catch (err) { setStatus(msg(err)); del.disabled = false; }
      });
      sig.appendChild(del);
    }
    li.append(t, sig);
    r.notes.appendChild(li);
  }
}

function addCards(list, { atStart = false } = {}) {
  const frag = document.createDocumentFragment();
  for (const p of list) {
    if (cards.has(p.id)) continue;
    const r = makeCard(p);
    cards.set(p.id, r);
    updateCard(r);
    frag.appendChild(r.el);
  }
  if (atStart) grid.prepend(frag); else grid.appendChild(frag);
  emptyEl.hidden = photos.length > 0;
}

async function loadPage() {
  const before = photos.length ? photos[photos.length - 1].createdAt : null;
  const res = await data.listPhotos({ before, limit: PAGE });
  photos.push(...res.photos);
  hasMore = res.hasMore;
  addCards(res.photos);
  $("more-wrap").hidden = !hasMore;
}

$("more").addEventListener("click", async () => {
  const b = $("more"); b.disabled = true; b.textContent = "Loading…";
  try { await loadPage(); } catch (err) { setStatus(msg(err)); }
  b.disabled = false; b.textContent = "Show more photos";
});

// ---- Sign-in ------------------------------------------------------------
async function startSignIn() {
  try { await data.signIn(); } catch (err) { setStatus("Sign-in didn't start. " + msg(err)); }
}
$("sign-out").addEventListener("click", () => data.signOut());

function applyUser(u) {
  user = u;
  $("account").hidden = !u;
  $("account-name").textContent = u ? u.name : "";
  $("add-btn").hidden = false;
  if (!u) { $("upload-dialog").close(); $("note-dialog").close(); }
  for (const r of cards.values()) updateCard(r);
}

// ---- Upload ---------------------------------------------------------------
const up = {
  form: $("upload"), file: $("up-file"), choose: $("up-choose"), preview: $("up-preview"), caption: $("up-caption"),
  err: $("up-err"), submit: $("up-submit"), cancel: $("up-cancel"), full: null, thumb: null, url: null,
};

async function resize(file, max, quality) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); // transparent PNGs get a white background
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", quality));
}

function resetUpload() {
  if (up.url) URL.revokeObjectURL(up.url);
  up.full = up.thumb = up.url = null;
  up.file.value = ""; up.caption.value = "";
  $("up-line").value = ""; $("up-who").value = ""; $("up-source").value = "";
  $("up-agree").checked = false;
  up.preview.textContent = "No photo chosen";
  up.err.hidden = true;
  up.submit.disabled = true; up.submit.textContent = "Add to gallery";
}
function syncUpload() {
  up.submit.disabled = !up.full || !$("up-line").value.trim() || !$("up-who").value.trim() || !$("up-agree").checked;
}
const showUpErr = (t) => { up.err.textContent = t; up.err.hidden = false; };

$("add-btn").addEventListener("click", () => {
  if (!user) { startSignIn(); return; }
  $("upload-dialog").showModal();
});
up.cancel.addEventListener("click", () => { resetUpload(); $("upload-dialog").close(); });
up.choose.addEventListener("click", () => up.file.click());
$("up-line").addEventListener("input", syncUpload);
$("up-who").addEventListener("input", syncUpload);
$("up-agree").addEventListener("change", syncUpload);
$("up-rules-link").addEventListener("click", () => {
  $("upload-dialog").close();
  const d = $("rules"); d.open = true;
  d.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  d.querySelector("summary").focus({ preventScroll: true });
});

up.file.addEventListener("change", async () => {
  const f = up.file.files && up.file.files[0];
  if (!f) return;
  up.err.hidden = true;
  if (!f.type.startsWith("image/")) { showUpErr("Choose a photo (JPG, PNG or WebP)."); return; }
  if (f.size > 30 * 1024 * 1024) { showUpErr("That photo is over 30 MB. Choose a smaller one."); return; }
  up.preview.textContent = "Preparing…";
  try {
    up.full = await resize(f, 1600, 0.85);   // about 200–400 KB
    up.thumb = await resize(f, 600, 0.78);   // about 40–80 KB, shown in the grid
  } catch {
    up.full = up.thumb = null;
    up.preview.textContent = "No photo chosen";
    showUpErr("This photo couldn't be read. Try a JPG or PNG.");
    return;
  }
  if (up.url) URL.revokeObjectURL(up.url);
  up.url = URL.createObjectURL(up.thumb);
  up.preview.textContent = "";
  const img = document.createElement("img"); img.src = up.url; img.alt = "Selected photo";
  up.preview.appendChild(img);
  syncUpload();
});

up.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!up.full || !user) return;
  up.submit.disabled = true; up.submit.textContent = "Uploading…"; up.err.hidden = true;
  try {
    const p = await data.addPhoto({
      full: up.full, thumb: up.thumb,
      caption: titleCase(up.caption.value).slice(0, 80),
      line: titleCase($("up-line").value).slice(0, 150),
      who: titleCase($("up-who").value).slice(0, 60),
      source: titleCase($("up-source").value).slice(0, 80),
    });
    photos.unshift(p);
    addCards([p], { atStart: true });
    resetUpload(); $("upload-dialog").close();
    setStatus("Photo added.");
  } catch (err) {
    showUpErr(err.code === "unknown" ? "The upload didn't go through. Try again." : msg(err));
    up.submit.disabled = false; up.submit.textContent = "Add to gallery";
  }
});

// ---- Add note window ------------------------------------------------------
let noteCard = null;
const nt = { dlg: $("note-dialog"), form: $("note-form"), line: $("nt-line"), who: $("nt-who"), source: $("nt-source"), err: $("nt-err"), submit: $("nt-submit") };
const syncNote = () => { nt.submit.disabled = !nt.line.value.trim() || !nt.who.value.trim(); };
function openNote(r) {
  noteCard = r;
  nt.line.value = nt.who.value = nt.source.value = "";
  nt.err.hidden = true; nt.submit.textContent = "Add note"; syncNote();
  nt.dlg.showModal();
}
nt.line.addEventListener("input", syncNote);
nt.who.addEventListener("input", syncNote);
$("nt-cancel").addEventListener("click", () => nt.dlg.close());
nt.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = noteCard;
  if (!r || !user) return;
  nt.submit.disabled = true; nt.submit.textContent = "Adding…"; nt.err.hidden = true;
  try {
    const note = await data.addNote(r.p.id, {
      line: titleCase(nt.line.value).slice(0, 150),
      who: titleCase(nt.who.value).slice(0, 60),
      source: titleCase(nt.source.value).slice(0, 80),
    });
    r.p.noteCount++;
    nt.dlg.close();
    if (r.notesLoaded) { r.list.push(note); renderNotes(r); } else await loadNotes(r);
    setStatus("");
  } catch (err) {
    nt.err.textContent = msg(err); nt.err.hidden = false;
    nt.submit.disabled = false; nt.submit.textContent = "Add note";
  }
});

// ---- Start --------------------------------------------------------------
function showSetupNeeded() {
  setStatus("");
  const box = document.createElement("div");
  box.className = "setup";
  box.innerHTML = `<h2>Almost there</h2><p>This gallery isn't connected to a database yet. Add your Supabase project URL and public key to <code>config.js</code>, then reload. The setup guide (README.md) walks through it.</p>`;
  grid.before(box);
}

async function start() {
  try { data.init({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY }); }
  catch (err) {
    if (err.code === "not_configured") { showSetupNeeded(); return; }
    if (err.code === "secret_key") { setStatus("config.js contains a secret key. Replace it with the publishable key; the gallery won't run with a secret key."); return; }
    throw err;
  }

  data.onAuthChange(applyUser);
  const slow = setTimeout(() => setStatus("Still loading… the gallery may be waking up."), 8000);
  try {
    await loadPage();
    setStatus("");
  } catch (err) {
    setStatus(msg(err));
  } finally { clearTimeout(slow); }
  emptyEl.hidden = photos.length > 0;
}
start();
 
