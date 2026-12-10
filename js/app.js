// =====================================================================
// Data layer: Supabase.
// Everything that talks to the database, storage and sign-in lives here.
// To move to Firebase later, write js/data-firebase.js with the SAME
// exported functions and change the one import line in js/app.js.
// =====================================================================
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm";

const BUCKET = "photos";
let sb = null;
let currentUser = null; // { id, name, isAdmin } or null

/** Thrown errors carry a short `code` the page turns into friendly words. */
function fail(code, cause) {
  const e = new Error(code);
  e.code = code;
  e.cause = cause;
  return e;
}
function codeFrom(error) {
  const msg = `${error?.message || ""} ${error?.hint || ""}`;
  for (const c of ["wrong_password", "not_allowed", "not_found", "not_signed_in", "daily_photo_limit", "daily_note_limit", "photo_note_limit"]) {
    if (msg.includes(c)) return c;
  }
  if (/payload too large|exceeded the maximum allowed size/i.test(msg)) return "too_large";
  if (/mime type|invalid_mime/i.test(msg)) return "unsupported_type";
  if (/row-level security|permission denied|violates/i.test(msg)) return "not_allowed";
  if (/fetch|network/i.test(msg)) return "network";
  return "unknown";
}
function atobSafe(s) { try { return atob((s || "").replace(/-/g, "+").replace(/_/g, "/")); } catch { return ""; } }
const publicUrl = (path) => sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

// ---- Setup & sign-in -------------------------------------------------

export function init({ url, anonKey }) {
  if (!url || !anonKey || url.includes("YOUR-") || anonKey.includes("YOUR-")) throw fail("not_configured");
  // Refuse a secret key: it would give every visitor full control of the database.
  if (anonKey.startsWith("sb_secret_") || /service_role/.test(atobSafe(anonKey.split(".")[1]))) throw fail("secret_key");
  // Keep only the address itself, in case "/rest/v1/" or a trailing slash was copied along with it.
  try { url = new URL(url).origin; } catch { throw fail("not_configured"); }
  sb = createClient(url, anonKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: "pkce" } });;
}

async function loadUser(session) {
  if (!session?.user) return null;
  const u = session.user;
  const fallback = u.user_metadata?.full_name || u.user_metadata?.name || "You";
  const { data } = await sb.from("profiles").select("display_name, is_admin").eq("id", u.id).maybeSingle();
  return { id: u.id, name: data?.display_name || fallback, isAdmin: !!data?.is_admin };
}

/** Calls cb(user|null) now and whenever someone signs in or out. */
export function onAuthChange(cb) {
  sb.auth.getSession().then(async ({ data }) => {
    currentUser = await loadUser(data.session);
    cb(currentUser);
  });
  sb.auth.onAuthStateChange((event, session) => {
    if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") return;
    // Run outside the auth callback, as Supabase recommends.
    setTimeout(async () => { currentUser = await loadUser(session); cb(currentUser); }, 0);
  });
}

export async function signIn() {
  const redirectTo = window.location.origin + window.location.pathname;
  const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  if (error) throw fail(codeFrom(error), error);
}

export async function signOut() {
  await sb.auth.signOut();
}

// ---- Photos ----------------------------------------------------------

const PHOTO_FIELDS = "id, seq, user_id, image_path, thumb_path, caption, line, who, source, note_count, created_at, profiles(display_name)";

function toPhoto(row) {
  return {
    id: row.id,
    seq: row.seq,
    userId: row.user_id,
    authorName: row.profiles?.display_name || "A member",
    imageUrl: publicUrl(row.image_path),
    thumbUrl: publicUrl(row.thumb_path),
    caption: row.caption || "",
    line: row.line,
    who: row.who,
    source: row.source || "",
    createdAt: row.created_at,
    noteCount: row.note_count ?? 0,
  };
}

/** Newest first. Pass the last photo's createdAt as `before` to get the next page. */
export async function listPhotos({ before = null, limit = 24 } = {}) {
  let q = sb.from("photos").select(PHOTO_FIELDS).order("created_at", { ascending: false }).limit(limit + 1);
  if (before) q = q.lt("created_at", before);
  const { data, error } = await q;
  if (error) throw fail(codeFrom(error), error);
  const rows = data || [];
  return { photos: rows.slice(0, limit).map(toPhoto), hasMore: rows.length > limit };
}

/** full and thumb are JPEG Blobs prepared by the page. */
export async function addPhoto({ full, thumb, caption, line, who, source }) {
  if (!currentUser) throw fail("not_signed_in");
  const id = crypto.randomUUID();
  const imagePath = `${currentUser.id}/${id}.jpg`;
  const thumbPath = `${currentUser.id}/${id}_thumb.jpg`;
  const store = sb.storage.from(BUCKET);
  const opts = { contentType: "image/jpeg", cacheControl: "31536000", upsert: false };

  const a = await store.upload(imagePath, full, opts);
  if (a.error) throw fail(codeFrom(a.error), a.error);
  const b = await store.upload(thumbPath, thumb, opts);
  if (b.error) { await store.remove([imagePath]); throw fail(codeFrom(b.error), b.error); }

  const { data, error } = await sb.from("photos")
    .insert({ image_path: imagePath, thumb_path: thumbPath, caption, line, who, source })
    .select(PHOTO_FIELDS).single();
  if (error) { await store.remove([imagePath, thumbPath]); throw fail(codeFrom(error), error); }
  return toPhoto(data);
}

/** The password is checked by the database, never in the page. */
export async function removePhoto(photoId, password) {
  const { data, error } = await sb.rpc("remove_photo", { p_photo_id: photoId, p_password: password });
  if (error) throw fail(codeFrom(error), error);
  const row = Array.isArray(data) ? data[0] : data;
  if (row) await sb.storage.from(BUCKET).remove([row.image_path, row.thumb_path]); // best effort
}

// ---- Notes -----------------------------------------------------------

function toNote(row) {
  return {
    id: row.id,
    userId: row.user_id,
    authorName: row.profiles?.display_name || "A member",
    text: row.body,
    who: row.who || "",
    source: row.source || "",
    createdAt: row.created_at,
  };
}

export async function listNotes(photoId) {
  const { data, error } = await sb.from("notes")
    .select("id, user_id, body, who, source, created_at, profiles(display_name)")
    .eq("photo_id", photoId).order("created_at", { ascending: true }).limit(500);
  if (error) throw fail(codeFrom(error), error);
  return (data || []).map(toNote);
}

export async function addNote(photoId, { line, who, source }) {
  if (!currentUser) throw fail("not_signed_in");
  const { data, error } = await sb.from("notes")
    .insert({ photo_id: photoId, body: line, who, source })
    .select("id, user_id, body, who, source, created_at, profiles(display_name)").single();
  if (error) throw fail(codeFrom(error), error);
  return toNote(data);
}

export async function deleteNote(noteId) {
  const { error, count } = await sb.from("notes").delete({ count: "exact" }).eq("id", noteId);
  if (error) throw fail(codeFrom(error), error);
  if (count === 0) throw fail("not_allowed");
}
