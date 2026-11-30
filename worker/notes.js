// Message wall helpers with no storage or crypto in them, so the tests can import them.
import { badName, normalize } from "./moderation.js";

export const NOTE_MAX = 2000;
export const NOTE_LINES = 40;
export const REPLY_MAX = 500;
export const REPLY_LINES = 10;
export const MAX_REPLIES = 100;

// Clean multi-line user text: strips control/bidi characters, collapses spaces per line,
// limits consecutive blank lines to 2 and total lines to `maxLines`, then caps at `maxChars`.
export function cleanLines(raw, maxChars, maxLines) {
  let lines = 0;
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n/g, () => (++lines < maxLines ? "\n" : " "))
    .trim()
    .slice(0, maxChars);
}

// the name a note or reply is signed with ("trainer" when it is empty or refused)
export function wallName(raw) {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16);
  if (!name || badName(name) || /admin|moderador|moderator|staff/.test(normalize(name))) return "trainer";
  return name;
}

export function cleanAuthorQuery(raw) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16)
    .toLowerCase();
}

export function matchesAuthor(entry, query) {
  if (!query) return true;
  if (!entry || typeof entry !== "object") return false;
  return String(entry.name || "").toLowerCase().includes(String(query).toLowerCase());
}

// Never expose `owner` hash to browsers; mark `mine` only for the matching wall key.
export function shownEntry(id, entry, asking, { includeOpen = false } = {}) {
  if (!entry || typeof entry !== "object") return null;
  const { owner, ...rest } = entry;
  return {
    id,
    ...rest,
    ...(asking && owner && asking === owner && { mine: true }),
    ...(includeOpen && !owner && { open: true }),
  };
}

// Newest-first wall page with optional case-insensitive author substring filter.
// `list` implements Cloudflare DO storage.list({ prefix, reverse, limit, end }).
export async function pageNewNotes(list, { cursor = null, author = "", limit = 30, batch = 100, rounds = 50 } = {}) {
  if (!author) {
    const found = [...(await list({ prefix: "note:", reverse: true, limit: limit + 1, ...(cursor && { end: cursor }) }))];
    const page = found.slice(0, limit);
    return { page, next: found.length > limit ? page.at(-1)[0] : null };
  }
  const page = [];
  let scan = cursor;
  for (let round = 0; round < rounds; round++) {
    const found = [...(await list({ prefix: "note:", reverse: true, limit: batch, ...(scan && { end: scan }) }))];
    for (const [id, n] of found) {
      scan = id;
      if (!matchesAuthor(n, author)) continue;
      if (page.length < limit) page.push([id, n]);
      else return { page, next: page.at(-1)[0] };
    }
    if (found.length < batch) return { page, next: null };
  }
  return { page, next: page.length ? scan : null };
}

// Most-liked-first wall page (`top:` index, then unliked `note:` entries newest-first),
// supporting optional case-insensitive author filtering without skipping across phases.
export async function pageTopNotes(list, get, { cursor = null, author = "", limit = 30, batch = 100, rounds = 50, afterAll = "note:999999999999999-zzzzzz" } = {}) {
  const page = [];
  if (!author) {
    if (!cursor || cursor.startsWith("top:")) {
      const keys = [...(await list({ prefix: "top:", reverse: true, limit: limit + 1, ...(cursor && { end: cursor }) })).keys()];
      const ids = keys.slice(0, limit).map((k) => k.slice(11));
      const got = ids.length ? await get(ids) : new Map();
      for (const id of ids) if (got.has(id)) page.push([id, got.get(id)]);
      if (keys.length > limit) return { page, next: keys[limit - 1] };
      cursor = afterAll;
    }
    for (let round = 0; round < 5 && page.length < limit; round++) {
      const found = [...(await list({ prefix: "note:", reverse: true, limit: batch, end: cursor }))];
      for (const [id, n] of found) {
        if (page.length === limit) return { page, next: cursor };
        cursor = id;
        if (!(n.likes > 0)) page.push([id, n]);
      }
      if (found.length < batch) return { page, next: null };
    }
    return { page, next: cursor };
  }

  let usedRounds = 0;
  if (!cursor || cursor.startsWith("top:")) {
    let topScan = cursor;
    let lastKey = null;
    let topDone = false;
    while (usedRounds < rounds) {
      usedRounds++;
      const keys = [...(await list({ prefix: "top:", reverse: true, limit: batch, ...(topScan && { end: topScan }) })).keys()];
      const ids = keys.map((k) => k.slice(11));
      const got = ids.length ? await get(ids) : new Map();
      for (let i = 0; i < keys.length; i++) {
        topScan = keys[i];
        const n = got.get(ids[i]);
        if (!n || !matchesAuthor(n, author)) continue;
        if (page.length < limit) {
          page.push([ids[i], n]);
          lastKey = keys[i];
        } else {
          return { page, next: lastKey };
        }
      }
      if (keys.length < batch) {
        topDone = true;
        break;
      }
    }
    if (!topDone) return { page, next: page.length ? topScan : null };
    cursor = afterAll;
    if (usedRounds >= rounds) return { page, next: cursor };
  }

  let noteScan = cursor;
  let lastUnliked = null;
  while (usedRounds < rounds) {
    usedRounds++;
    const found = [...(await list({ prefix: "note:", reverse: true, limit: batch, end: noteScan }))];
    for (const [id, n] of found) {
      noteScan = id;
      if (n.likes > 0 || !matchesAuthor(n, author)) continue;
      if (page.length < limit) {
        page.push([id, n]);
        lastUnliked = id;
      } else {
        // If page was already filled by top: notes, resume unliked scan from `cursor` (`afterAll`).
        return { page, next: lastUnliked || cursor };
      }
    }
    if (found.length < batch) return { page, next: null };
  }
  return { page, next: page.length ? noteScan : null };
}

// The writer changed their name: their notes carry the new one. `notes` is a Map of id -> note;
// only the notes of `owner` whose name or gender changed come back (id -> new note), so only those are written.
export function renamedNotes(notes, owner, name, gender) {
  const out = new Map();
  if (!owner) return out;
  for (const [id, note] of notes) {
    if (!note || note.owner !== owner) continue;
    if (note.name === name && note.gender === gender) continue;
    out.set(id, { ...note, name, gender });
  }
  return out;
}
