// Message wall: a cork board in the town (3D) and the wall screen it opens (DOM).
// Notes come from /api/notes (worker/index.js keeps them forever); new, edited, deleted,
// liked and replied notes arrive live on the room's WebSocket.
import * as THREE from "three";
import "./board.css";

const COLORS = { cream: "#f4ead2", yellow: "#ffe08a", pink: "#ffc2cf", blue: "#bfe0ff", green: "#c9ecb4", lilac: "#dccbff" };
const NEAR = 5.5; // how close you need to be for the "read the wall" prompt
const MAX = 2000;
const REPLY_MAX = 500;
const PINS = ["#e0473e", "#3e7be0", "#e0b23e", "#3ea86a"];
const REPLY_ICON = '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5L3.5 14v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/></svg>';

// ---- 3D board ----
// same family as the houses around it: olive-brown planks, darker beams, the green of their roofs
const wood = new THREE.MeshLambertMaterial({ color: "#9a8a5a", flatShading: true });
const darkWood = new THREE.MeshLambertMaterial({ color: "#6f6342", flatShading: true });
const roofing = new THREE.MeshLambertMaterial({ color: "#1f7a5c", flatShading: true });
const cork = document.createElement("canvas");
cork.width = 96;
cork.height = 64;
const corkTex = new THREE.CanvasTexture(cork);
corkTex.magFilter = THREE.NearestFilter;
corkTex.minFilter = THREE.NearestFilter;
corkTex.colorSpace = THREE.SRGBColorSpace;

// deterministic "random" from a string, so a note always sits the same way
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function paintCork(notes) {
  const c = cork.getContext("2d");
  c.fillStyle = "#b8a274";
  c.fillRect(0, 0, 96, 64);
  // cork grain: specks from a small seeded generator (always the same board, evenly spread)
  let seed = 7;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 260; i++) {
    c.fillStyle = rand() < 0.66 ? "#a58f62" : "#c8b384";
    c.fillRect(Math.floor(rand() * 96), Math.floor(rand() * 64), 1, 1);
  }
  // the latest notes, as little papers with a pin
  const spots = [[6, 6], [30, 4], [55, 7], [76, 5], [10, 34], [36, 33], [60, 35], [80, 36]];
  notes.slice(0, spots.length).forEach((n, i) => {
    const [x, y] = spots[i];
    const h = hash(n.id);
    const w = 14 + (h % 4), ht = 18 + ((h >> 3) % 5);
    c.fillStyle = "rgba(0,0,0,.25)";
    c.fillRect(x + 1, y + 1, w, ht);
    c.fillStyle = COLORS[n.color] || COLORS.cream;
    c.fillRect(x, y, w, ht);
    c.fillStyle = "rgba(125,112,72,.1)"; // paper that has been outside for a while
    c.fillRect(x, y, w, ht);
    c.fillStyle = "rgba(60,40,30,.45)";
    for (let l = 0; l < 4; l++) c.fillRect(x + 2, y + 5 + l * 3, w - 4 - ((h >> l) % 5), 1);
    c.fillStyle = PINS[h % 4];
    c.fillRect(x + (w >> 1) - 1, y - 1, 3, 3);
  });
  corkTex.needsUpdate = true;
}
paintCork([]);

export function createBoard(scene) {
  const g = new THREE.Group();
  const box = (w, h, d, m, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    g.add(mesh);
    return mesh;
  };
  // posts stop under the roof
  box(0.5, 5.6, 0.5, darkWood, -3.4, 2.8, 0);
  box(0.5, 5.6, 0.5, darkWood, 3.4, 2.8, 0);
  box(7.2, 4.4, 0.35, wood, 0, 3.6, 0); // frame
  const panel = new THREE.Mesh(
    new THREE.PlaneGeometry(6.4, 3.7),
    new THREE.MeshLambertMaterial({ map: corkTex }),
  );
  panel.position.set(0, 3.6, 0.19);
  g.add(panel);
  // a little roof keeps the rain off
  const roofL = box(4.2, 0.25, 1.6, roofing, -1.9, 6.35, 0);
  roofL.rotation.z = 0.22;
  const roofR = box(4.2, 0.25, 1.6, roofing, 1.9, 6.35, 0);
  roofR.rotation.z = -0.22;
  // no light of its own: it stands by the lamp posts
  scene.add(g);
  return g;
}

// ---- wall screen ----
const $ = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};

const ago = (at) => {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 86400 * 30) return Math.floor(s / 86400) + " d ago";
  return new Date(at).toLocaleDateString();
};
const newestFirst = (a, b) => (a.id < b.id ? 1 : -1);
const cleanQuery = (s) => String(s ?? "")
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
  .replace(/\s+/g, " ")
  .trim()
  .slice(0, 16);
const matchesAuthor = (n, q) => !q || String(n?.name || "").toLowerCase().includes(q.toLowerCase());

// The "wall key": a random secret kept in this browser. The server stores its hash with each note you
// write, and showing it again is what lets you edit or delete that note (there are no accounts).
function wallKey(create) {
  try {
    let k = localStorage.getItem("wall-key");
    if (!k && create) {
      k = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("wall-key", k);
    }
    return k || "";
  } catch {
    return "";
  }
}

export function setupWall({ getName, getGender, isAdmin, getSession = () => "", openAuthor = () => {} }) {
  // a writer's name: a button that opens their profile (their account's, when they wrote it logged in)
  const author = (tag, cls, entry) => {
    const b = $(tag === "span" ? "button" : tag, cls + " author", entry.name || "someone");
    b.type = "button";
    b.title = "see " + (entry.name || "their") + "'s profile";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      openAuthor({ name: entry.name, gender: entry.gender === "female" ? "female" : "male", n: Number.isSafeInteger(entry.n) ? entry.n : -1 });
    });
    return b;
  };
  const notes = new Map(); // id -> note (current view: all or author-filtered)
  const previewNotes = new Map(); // id -> note (unfiltered latest notes for the 3D corkboard)
  const cards = new Map(); // id -> its paper on the cork
  let more = true, loading = false, open = false, color = "cream", total = 0, columns = [];
  // the order of the wall: "top" (most liked first) or "new". The server pages it; `cursor` is where the next page starts
  let sort = "top", cursor = null, round = 0;
  let authorQuery = "", searchTimer = 0;
  try { if (localStorage.getItem("wall-sort") === "new") sort = "new"; } catch {}
  const inOrder = (a, b) => (sort === "top" && (b.likes | 0) - (a.likes | 0)) || newestFirst(a, b);
  let editing = null; // id of the note being edited (the composer is reused), or null for a new one
  let draft = { text: "", color }; // a new note half written, kept while you edit another
  let activeReplyNoteId = null; // id of the note whose replies modal is open
  let replyRound = 0;
  const shownReplies = new Set();
  const bufferedReplies = new Map(); // id -> reply received over WS while GET /replies is in flight
  const deletedReplies = new Set(); // ids removed via WS while GET /replies is loading
  const myReplyIds = new Set();
  const pendingSelfReplies = []; // tracks in-flight POST /replies so WS broadcast never pops in for your own reply
  const myNoteIds = new Set();
  try {
    const rawMine = JSON.parse(localStorage.getItem("wall-mine-ids") || "[]");
    if (Array.isArray(rawMine)) {
      for (const id of rawMine.slice(-200)) {
        if (typeof id === "string" && id.startsWith("note:")) myNoteIds.add(id);
      }
    }
  } catch {}
  function saveMineIds() {
    try { localStorage.setItem("wall-mine-ids", JSON.stringify([...myNoteIds].slice(-200))); } catch {}
  }
  function syncMine(n, { strict = false } = {}) {
    if (!n?.id) return;
    if (n.mine === true) {
      if (myNoteIds.has(n.id)) return;
      myNoteIds.add(n.id);
      if (myNoteIds.size > 200) myNoteIds.delete(myNoteIds.values().next().value);
      saveMineIds();
    } else if (strict && !n.mine && myNoteIds.delete(n.id)) {
      saveMineIds();
    }
  }
  const isMyNote = (id) => !!(notes.get(id)?.mine || previewNotes.get(id)?.mine || myNoteIds.has(id));

  const root = $("div");
  root.id = "wall";
  root.hidden = true;
  root.innerHTML = `
    <div class="board" role="dialog" aria-label="message wall">
      <header>
        <b>message wall</b><small class="count"></small>
        <div class="sort" role="group" aria-label="order"><button type="button" data-sort="top">♥ top</button><button type="button" data-sort="new">new</button></div>
        <button class="write" type="button">+ pin<span> a note</span></button>
        <button class="close" type="button" aria-label="close">✕</button>
      </header>
      <div class="searchbar">
        <div class="search-box">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" class="search-input" maxlength="16" placeholder="search by author…" aria-label="search notes by author" autocomplete="off" spellcheck="false" />
          <button type="button" class="search-clear" aria-label="clear author search" hidden>✕</button>
        </div>
        <small class="search-status" hidden></small>
      </div>
      <div class="cork">
        <div class="notes"></div>
        <p class="empty" hidden>the wall is empty. be the first.</p>
        <div class="more"></div>
      </div>
    </div>
    <div class="over" data-over="compose" hidden>
      <form class="compose paper">
        <i class="pin"></i>
        <textarea maxlength="${MAX}" placeholder="leave something for whoever passes by…"></textarea>
        <div class="row"><div class="colors"></div><small class="left"></small></div>
        <div class="row">
          <small class="err"></small>
          <button type="button" class="cancel">cancel</button>
          <button type="submit" class="pin-it">pin it</button>
        </div>
      </form>
    </div>
    <div class="over" data-over="zoom" hidden></div>
    <div class="over" data-over="replies" hidden>
      <div class="replies-modal paper" role="dialog" aria-label="note replies">
        <i class="pin"></i>
        <div class="r-head">
          <button type="button" class="who author"></button>
          <time></time>
          <button type="button" class="r-close" aria-label="close replies">✕</button>
        </div>
        <p class="text r-orig"></p>
        <div class="r-orig-foot"></div>
        <div class="r-divider"><span>replies</span><small class="r-count"></small></div>
        <div class="r-list"></div>
        <form class="r-form">
          <textarea maxlength="${REPLY_MAX}" rows="2" placeholder="write a reply…"></textarea>
          <div class="row">
            <small class="err"></small>
            <small class="left"></small>
            <button type="submit" class="pin-it">reply</button>
          </div>
        </form>
      </div>
    </div>
    <div class="over" data-over="confirm" hidden>
      <div class="ask paper">
        <i class="pin"></i>
        <p class="text">delete this note?</p>
        <blockquote></blockquote>
        <small>it comes off the wall for everyone and can't be brought back.</small>
        <div class="row">
          <small class="err"></small>
          <button type="button" class="cancel">keep it</button>
          <button type="button" class="danger">delete</button>
        </div>
      </div>
    </div>`;
  const toastsEl = $("div");
  toastsEl.id = "wall-toasts";
  toastsEl.setAttribute("aria-live", "polite");
  document.body.append(root, toastsEl);

  const topOverlayVisible = () => !!document.querySelector("#enter:not([hidden]), #admin-login:not([hidden]), #github-login:not([hidden])");
  let observedInvites = false;
  function positionToasts() {
    const inv = document.getElementById("invites");
    if (inv && !observedInvites) {
      observedInvites = true;
      new MutationObserver(() => {
        if (toastEls.size) positionToasts();
      }).observe(inv, { childList: true, subtree: true, attributes: true });
    }
    const rect = inv && inv.children.length ? inv.getBoundingClientRect() : null;
    toastsEl.style.top = (rect && rect.height > 0 ? Math.max(20, Math.round(rect.bottom + 8)) : 20) + "px";
  }

  const toastEls = new Map(); // replyId -> { el, noteId, timer, remaining, started }
  function dismissToast(replyId) {
    const entry = toastEls.get(replyId);
    if (!entry) return;
    toastEls.delete(replyId);
    clearTimeout(entry.timer);
    entry.el.classList.add("out");
    setTimeout(() => entry.el.remove(), 170);
  }
  function dismissNoteToasts(noteId) {
    for (const [replyId, entry] of [...toastEls.entries()]) {
      if (entry.noteId === noteId) dismissToast(replyId);
    }
  }
  function pushReplyToast(noteId, reply) {
    if (!reply?.id || toastEls.has(reply.id) || topOverlayVisible()) return;
    while (toastEls.size >= 3) {
      const oldest = toastEls.keys().next().value;
      if (!oldest) break;
      dismissToast(oldest);
    }
    positionToasts();
    const n = notes.get(noteId) || previewNotes.get(noteId);
    const toast = $("div", "wall-toast glass");
    const top = $("div", "wt-top");
    const badge = $("span", "wt-badge", "new reply");
    const who = $("span", "wt-who " + (reply.gender === "female" ? "female" : "male"), reply.name || "someone");
    top.append(badge, who);
    if (n?.text) {
      const snippet = n.text.replace(/\s+/g, " ").trim();
      const short = snippet.length > 26 ? snippet.slice(0, 26) + "…" : snippet;
      if (short) top.append($("span", "wt-note", `on "${short}"`));
    }
    const closeBtn = $("button", "wt-close", "✕");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "dismiss notification");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeBtn.blur();
      dismissToast(reply.id);
    });
    top.append(closeBtn);
    const text = $("p", "wt-text", reply.text || ""); // textContent: safe
    const cta = $("small", "wt-cta", "click to view replies");
    toast.append(top, text, cta);
    const entry = { el: toast, noteId, timer: 0, remaining: 7000, started: 0 };
    const schedule = (ms) => {
      entry.started = Date.now();
      entry.remaining = ms;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => dismissToast(reply.id), ms);
    };
    toast.addEventListener("mouseenter", () => {
      clearTimeout(entry.timer);
      entry.remaining = Math.max(1200, entry.remaining - (Date.now() - entry.started));
    });
    toast.addEventListener("mouseleave", () => {
      if (toastEls.has(reply.id)) schedule(entry.remaining);
    });
    toast.addEventListener("click", () => {
      if (topOverlayVisible()) return;
      dismissToast(reply.id);
      for (const el of document.querySelectorAll(".social-card:not([hidden])")) {
        const closeBtn = el.querySelector(".close");
        if (closeBtn) closeBtn.click();
        else el.hidden = true;
      }
      zoom.hidden = true;
      confirm.hidden = true;
      if (!compose.hidden) closeCompose();
      if (!open) show();
      openReplies(noteId);
    });
    toastEls.set(reply.id, entry);
    toastsEl.append(toast);
    schedule(7000);
  }

  const elCork = root.querySelector(".cork");
  const elNotes = root.querySelector(".notes");
  const elCount = root.querySelector(".count");
  const elEmpty = root.querySelector(".empty");
  const searchInput = root.querySelector(".search-input");
  const searchClear = root.querySelector(".search-clear");
  const searchStatus = root.querySelector(".search-status");
  const compose = root.querySelector("[data-over=compose]");
  const zoom = root.querySelector("[data-over=zoom]");
  const repliesOver = root.querySelector("[data-over=replies]");
  const repliesBox = repliesOver.querySelector(".replies-modal");
  const repliesList = repliesBox.querySelector(".r-list");
  const repliesCountEl = repliesBox.querySelector(".r-count");
  const replyForm = repliesBox.querySelector(".r-form");
  const replyArea = replyForm.querySelector("textarea");
  const replyLeft = replyForm.querySelector(".left");
  const replyErr = replyForm.querySelector(".err");
  const confirm = root.querySelector("[data-over=confirm]");
  const form = compose.querySelector("form");
  const area = form.querySelector("textarea");
  const left = form.querySelector(".left");
  const err = form.querySelector(".err");
  const colors = form.querySelector(".colors");
  for (const [name, hex] of Object.entries(COLORS)) {
    const b = $("button", name === color ? "on" : "");
    b.type = "button";
    b.style.background = hex;
    b.setAttribute("aria-label", name + " paper");
    b.dataset.color = name;
    b.addEventListener("click", () => {
      setColor(name);
      area.focus({ preventScroll: true });
    });
    colors.append(b);
  }
  function setColor(name) {
    color = COLORS[name] ? name : "cream";
    colors.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.color === color));
    form.dataset.color = color;
  }
  setColor(color);

  const updateLeft = () => {
    const n = MAX - area.value.length;
    left.textContent = n < 300 ? `${n} left` : "";
  };
  area.addEventListener("input", updateLeft);

  const updateReplyLeft = () => {
    const n = REPLY_MAX - replyArea.value.length;
    replyLeft.textContent = n < 120 ? `${n} left` : "";
  };
  replyArea.addEventListener("input", updateReplyLeft);

  // while the wall is open every key belongs to it: no walking, no chat, no game shortcuts.
  // Esc closes one layer at a time; Cmd/Ctrl+Enter pins the note/reply being written; E or B closes the wall
  addEventListener("keydown", (e) => {
    if (!open) return;
    e.stopPropagation();
    const typingHere = ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName);
    if (e.key === "Escape") {
      e.preventDefault(); // don't let <input type="search"> wipe its own value before closing
      if (!confirm.hidden) confirm.hidden = true;
      else if (!repliesOver.hidden) closeReplies();
      else if (!zoom.hidden) zoom.hidden = true;
      else if (!compose.hidden) closeCompose();
      else close();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      if (!compose.hidden) form.requestSubmit();
      else if (!repliesOver.hidden) replyForm.requestSubmit();
    }
    // the keys that open the wall also close it (not while typing in search or modals)
    else if (/^[eb]$/i.test(e.key) && !typingHere && compose.hidden && confirm.hidden && repliesOver.hidden && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) close();
  }, true);

  function card(n) {
    const el = $("article", "paper");
    el.dataset.color = n.color;
    const h = hash(n.id);
    el.style.setProperty("--tilt", ((h % 7) - 3) * 0.45 + "deg");
    el.style.setProperty("--pin", PINS[h % 4]);
    const text = $("p", "text", n.text); // textContent: never HTML from a note
    const foot = $("footer");
    const time = $("time", "", ago(n.at) + (n.edited ? " · edited" : ""));
    time.dataset.at = n.at;
    if (n.edited) time.title = "edited " + ago(n.edited);
    foot.append(author("span", "who " + n.gender, n), time, replyButton(n.id), likeButton(n.id));
    el.append($("i", "pin"), text, foot);
    // your own note: edit and delete. The admin can delete any note. Deleting always asks first
    if (n.mine || isAdmin()) {
      const acts = $("div", "acts");
      const act = (label, fn) => {
        const b = $("button", "", label);
        b.type = "button";
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        acts.append(b);
      };
      if (n.mine) act("edit", () => openCompose(n));
      // a note from before notes had owners: the admin can take it, and then edit it
      else if (n.open) act("claim", () => claim(n));
      act("delete", () => askDelete(n));
      el.classList.toggle("mine", !!n.mine);
      el.append(acts);
    }
    // a long note is cut on the cork and opens whole on click
    el.addEventListener("click", () => {
      if (!el.classList.contains("long")) return;
      const big = el.cloneNode(true);
      big.classList.remove("long", "new");
      big.querySelector(".acts")?.remove();
      big.querySelector(".reply-btn").replaceWith(replyButton(n.id));
      big.querySelector(".like").replaceWith(likeButton(n.id)); // a clone doesn't keep the click
      zoom.replaceChildren(big);
      zoom.hidden = false;
    });
    return el;
  }

  // ---- likes ----
  // every heart of a note on screen (its paper on the cork, the zoomed note, and the replies modal)
  function paintLike(id, el) {
    const n = notes.get(id) || previewNotes.get(id);
    for (const b of el ? [el] : root.querySelectorAll(".like")) {
      if (b.dataset.id !== id || !n) continue;
      b.textContent = "♥" + (n.likes > 0 ? " " + n.likes : "");
      b.classList.toggle("on", !!n.liked);
      b.setAttribute("aria-pressed", !!n.liked);
      b.title = n.liked ? "unlike" : "like";
    }
  }
  function likeButton(id) {
    const b = $("button", "like");
    b.type = "button";
    b.dataset.id = id;
    b.addEventListener("click", (e) => { e.stopPropagation(); like(id); });
    paintLike(id, b);
    return b;
  }
  const liking = new Set(); // notes with a like on its way
  async function like(id) {
    const n = notes.get(id) || previewNotes.get(id);
    if (!n || liking.has(id)) return;
    liking.add(id);
    const on = !n.liked;
    // show it at once; the answer (or the room's broadcast) brings the real count
    const set = (likes, liked) => {
      for (const map of [notes, previewNotes]) {
        const x = map.get(id);
        if (x) { x.likes = likes; x.liked = liked; }
      }
      paintLike(id);
    };
    set(Math.max(0, (n.likes | 0) + (on ? 1 : -1)), on);
    try {
      const r = await fetch(`/api/notes/${id}/like`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: wallKey(true), on }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "could not like it");
      set(body.likes, body.liked);
    } catch (x) {
      const cur = notes.get(id) || previewNotes.get(id);
      set(Math.max(0, (cur?.likes | 0) + (on ? -1 : 1)), !on);
      for (const b of root.querySelectorAll(".like")) if (b.dataset.id === id) b.title = x.message;
    }
    liking.delete(id);
  }
  function onNoteLiked(id, likes) {
    if (liking.has(id)) return; // our own like: its answer has the count
    for (const map of [notes, previewNotes]) {
      const n = map.get(id);
      if (n) n.likes = likes;
    }
    paintLike(id);
  }

  // ---- replies ----
  function paintReply(id, el) {
    const n = notes.get(id) || previewNotes.get(id);
    const count = n?.replies | 0;
    for (const b of el ? [el] : root.querySelectorAll(".reply-btn")) {
      if (b.dataset.id !== id || !n) continue;
      b.innerHTML = REPLY_ICON;
      if (count > 0) b.append(" " + count);
      b.classList.toggle("has", count > 0);
      b.title = count ? `${count} ${count === 1 ? "reply" : "replies"}` : "reply";
      b.setAttribute("aria-label", count ? `replies (${count})` : "reply to note");
    }
    if (activeReplyNoteId === id && !repliesOver.hidden) {
      repliesCountEl.textContent = count ? `(${count})` : "";
    }
  }
  function replyButton(id) {
    const b = $("button", "reply-btn");
    b.type = "button";
    b.dataset.id = id;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      zoom.hidden = true;
      openReplies(id);
    });
    paintReply(id, b);
    return b;
  }

  function renderReplyItem(noteId, r) {
    const item = $("article", "r-item");
    item.dataset.replyId = r.id;
    const head = $("div", "r-item-head");
    const who = author("span", "who " + (r.gender === "female" ? "female" : "male"), r);
    const time = $("time", "", ago(r.at));
    time.title = new Date(r.at).toLocaleString();
    head.append(who, time);
    if (r.mine || isAdmin()) {
      const acts = $("div", "r-acts");
      const delBtn = $("button", "r-del", "delete");
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        if (acts.dataset.confirm === "1") return;
        acts.dataset.confirm = "1";
        const ask = $("span", "r-confirm");
        const label = $("small", "", "delete?");
        const yes = $("button", "r-yes", "yes");
        const no = $("button", "r-no", "no");
        yes.type = no.type = "button";
        no.addEventListener("click", () => { delete acts.dataset.confirm; acts.replaceChildren(delBtn); });
        yes.addEventListener("click", () => deleteReply(noteId, r, item, acts, delBtn));
        ask.append(label, yes, no);
        acts.replaceChildren(ask);
      });
      acts.append(delBtn);
      head.append(acts);
    }
    const body = $("p", "r-body", r.text); // textContent: safe
    item.append(head, body);
    return item;
  }

  function setRepliesEmpty(msg) {
    const old = repliesList.querySelector(".r-empty");
    if (old) old.remove();
    if (!repliesList.querySelector(".r-item")) {
      repliesList.append($("p", "r-empty", msg));
    }
  }

  function paintReplyHeader(noteId, n) {
    const h = hash(noteId);
    repliesBox.style.setProperty("--pin", PINS[h % 4]);
    const headWho = repliesBox.querySelector(".r-head .who");
    const headTime = repliesBox.querySelector(".r-head time");
    if (!n) {
      repliesBox.dataset.color = "cream";
      headWho.hidden = true;
      headWho.className = "who author";
      headWho.textContent = "";
      headTime.textContent = "";
      headTime.title = "";
      repliesBox.querySelector(".r-orig").textContent = "loading note…";
      repliesBox.querySelector(".r-orig-foot").replaceChildren();
      repliesCountEl.textContent = "";
      return;
    }
    repliesBox.dataset.color = n.color || "cream";
    headWho.hidden = false;
    headWho.className = "who author " + (n.gender === "female" ? "female" : "male");
    headWho.textContent = n.name;
    headWho.onclick = (e) => (e.stopPropagation(), openAuthor({ name: n.name, gender: n.gender === "female" ? "female" : "male", n: Number.isSafeInteger(n.n) ? n.n : -1 }));
    headTime.textContent = ago(n.at) + (n.edited ? " · edited" : "");
    headTime.title = n.edited ? "edited " + ago(n.edited) : new Date(n.at).toLocaleString();
    repliesBox.querySelector(".r-orig").textContent = n.text;
    const foot = repliesBox.querySelector(".r-orig-foot");
    if (!foot.querySelector(`.like[data-id="${noteId}"]`)) foot.replaceChildren(likeButton(noteId));
    else paintLike(noteId);
    repliesCountEl.textContent = (n.replies | 0) > 0 ? `(${n.replies | 0})` : "";
  }

  async function openReplies(noteId) {
    const n = notes.get(noteId) || previewNotes.get(noteId);
    activeReplyNoteId = noteId;
    const roundNow = ++replyRound;
    shownReplies.clear();
    bufferedReplies.clear();
    deletedReplies.clear();

    paintReplyHeader(noteId, n);

    repliesList.replaceChildren($("p", "r-empty", "loading replies…"));
    replyForm.classList.remove("busy");
    replyErr.textContent = "";
    replyArea.value = "";
    updateReplyLeft();
    repliesOver.hidden = false;
    replyArea.focus({ preventScroll: true });

    try {
      const key = wallKey();
      const r = await fetch(`/api/notes/${noteId}/replies`, key ? { headers: { "X-Wall-Key": key } } : {});
      const body = await r.json().catch(() => ({}));
      if (roundNow !== replyRound || activeReplyNoteId !== noteId || repliesOver.hidden) return;
      if (!r.ok) throw new Error(body.error || "could not load replies");
      repliesList.replaceChildren();
      shownReplies.clear();
      let skipped = 0;
      for (const rep of body.replies || []) {
        if (deletedReplies.has(rep.id)) { skipped++; continue; }
        if (shownReplies.has(rep.id)) continue;
        shownReplies.add(rep.id);
        repliesList.append(renderReplyItem(noteId, rep));
      }
      for (const rep of bufferedReplies.values()) {
        if (deletedReplies.has(rep.id) || shownReplies.has(rep.id)) continue;
        shownReplies.add(rep.id);
        repliesList.append(renderReplyItem(noteId, rep));
      }
      bufferedReplies.clear();
      if (body.note) {
        syncMine(body.note, { strict: true });
        const count = Math.max((body.note.replies | 0) - skipped, shownReplies.size);
        const updated = { ...body.note, replies: count };
        if (notes.has(noteId)) notes.set(noteId, { ...notes.get(noteId), ...updated });
        previewNotes.set(noteId, { ...(previewNotes.get(noteId) || {}), ...updated });
        paintReplyHeader(noteId, notes.get(noteId) || previewNotes.get(noteId));
        paintReply(noteId);
      }
      setRepliesEmpty("no replies yet. start the conversation!");
      repliesList.scrollTop = repliesList.scrollHeight;
    } catch (x) {
      if (roundNow !== replyRound || activeReplyNoteId !== noteId || repliesOver.hidden) return;
      if (!notes.get(noteId) && !previewNotes.get(noteId)) repliesBox.querySelector(".r-orig").textContent = "";
      repliesList.replaceChildren($("p", "r-empty", x.message || "could not load replies"));
    }
  }

  function closeReplies() {
    activeReplyNoteId = null;
    replyRound++;
    shownReplies.clear();
    bufferedReplies.clear();
    deletedReplies.clear();
    repliesOver.hidden = true;
    replyForm.classList.remove("busy");
    replyErr.textContent = "";
  }

  async function deleteReply(noteId, r, item, acts, delBtn) {
    const headers = {};
    if (r.mine) headers["X-Wall-Key"] = wallKey();
    else try { headers.Authorization = "Bearer " + (localStorage.getItem("admin-password") || ""); } catch {}
    item.classList.add("busy");
    replyErr.textContent = "";
    try {
      const res = await fetch(`/api/notes/${noteId}/replies/${r.id}`, { method: "DELETE", headers });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "could not delete reply");
      onNoteReplyDeleted(noteId, r.id, body.replies);
    } catch (x) {
      item.classList.remove("busy");
      delete acts.dataset.confirm;
      acts.replaceChildren(delBtn);
      replyErr.textContent = x.message;
    }
  }

  replyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (replyForm.classList.contains("busy")) return;
    const noteId = activeReplyNoteId;
    if (!noteId) return;
    const roundAtSend = replyRound;
    const text = replyArea.value.trim();
    if (!text) return replyArea.focus({ preventScroll: true });
    replyErr.textContent = "";
    replyForm.classList.add("busy");
    const selfPending = {
      noteId,
      name: String(getName() || "").replace(/\s+/g, " ").trim().slice(0, 16) || "trainer",
      text,
      at: Date.now(),
      done: false,
    };
    pendingSelfReplies.push(selfPending);
    try {
      const r = await fetch(`/api/notes/${noteId}/replies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, name: getName(), gender: getGender(), key: wallKey(true), ...(getSession() && { session: getSession() }) }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "could not send reply");
      if (body.reply?.id) {
        myReplyIds.add(body.reply.id);
        if (myReplyIds.size > 200) myReplyIds.delete(myReplyIds.values().next().value);
      }
      selfPending.done = true;
      for (const map of [notes, previewNotes]) {
        const cur = map.get(noteId);
        if (cur) cur.replies = body.replies;
      }
      paintReply(noteId);
      if (roundAtSend === replyRound && activeReplyNoteId === noteId && !repliesOver.hidden) {
        replyArea.value = "";
        updateReplyLeft();
        // if WebSocket broadcast already inserted this id, upgrade it with `mine: true`
        const existing = repliesList.querySelector(`[data-reply-id="${body.reply.id}"]`);
        const node = renderReplyItem(noteId, body.reply);
        if (existing) existing.replaceWith(node);
        else {
          repliesList.querySelector(".r-empty")?.remove();
          shownReplies.add(body.reply.id);
          repliesList.append(node);
        }
        repliesList.scrollTop = repliesList.scrollHeight;
      }
    } catch (x) {
      selfPending.done = true;
      if (roundAtSend === replyRound && activeReplyNoteId === noteId && !repliesOver.hidden) {
        replyErr.textContent = x.message;
      }
    } finally {
      const now = Date.now();
      for (let i = pendingSelfReplies.length - 1; i >= 0; i--) {
        if (pendingSelfReplies[i].done || now - pendingSelfReplies[i].at > 15000) pendingSelfReplies.splice(i, 1);
      }
    }
    if (roundAtSend === replyRound && activeReplyNoteId === noteId && !repliesOver.hidden) {
      replyForm.classList.remove("busy");
    }
  });

  repliesOver.querySelector(".r-close").addEventListener("click", closeReplies);
  repliesOver.addEventListener("click", (e) => e.target === repliesOver && closeReplies());

  function onNoteReply(noteId, reply, count) {
    for (const map of [notes, previewNotes]) {
      const n = map.get(noteId);
      if (n && count != null) n.replies = count;
    }
    paintReply(noteId);
    const viewingThread = activeReplyNoteId === noteId && !repliesOver.hidden;
    const ownReply = !!(reply?.mine || (reply?.id && myReplyIds.has(reply.id)) ||
      pendingSelfReplies.some((p) => !p.done && p.noteId === noteId && Date.now() - p.at < 15000 && (reply?.name === p.name || reply?.text === p.text)));
    if (reply?.id && isMyNote(noteId) && !ownReply && !viewingThread) {
      pushReplyToast(noteId, reply);
    }
    if (viewingThread && reply && !shownReplies.has(reply.id)) {
      // if GET /replies is still loading, buffer so replaceChildren() doesn't wipe it
      if (repliesList.querySelector(".r-empty")?.textContent === "loading replies…") {
        bufferedReplies.set(reply.id, reply);
        return;
      }
      const atBottom = repliesList.scrollHeight - repliesList.scrollTop - repliesList.clientHeight < 40;
      repliesList.querySelector(".r-empty")?.remove();
      shownReplies.add(reply.id);
      repliesList.append(renderReplyItem(noteId, reply));
      if (atBottom) repliesList.scrollTop = repliesList.scrollHeight;
    }
  }

  function onNoteReplyDeleted(noteId, replyId, count) {
    dismissToast(replyId);
    for (const map of [notes, previewNotes]) {
      const n = map.get(noteId);
      if (n && count != null) n.replies = count;
    }
    paintReply(noteId);
    if (activeReplyNoteId === noteId && !repliesOver.hidden) {
      deletedReplies.add(replyId);
      bufferedReplies.delete(replyId);
      shownReplies.delete(replyId);
      repliesList.querySelector(`[data-reply-id="${replyId}"]`)?.remove();
      if (repliesList.querySelector(".r-empty")?.textContent !== "loading replies…") {
        setRepliesEmpty("no replies yet. start the conversation!");
      }
    }
  }

  // ---- author search & sort ----
  function resetList() {
    round++; // a page still on its way belongs to the previous query/order: drop it
    notes.clear();
    cursor = null;
    more = true;
    loading = false;
    layout();
    elCork.scrollTop = 0;
    load();
  }

  function applySearch(raw, immediate = false) {
    const next = cleanQuery(raw);
    searchClear.hidden = !searchInput.value;
    clearTimeout(searchTimer);
    const commit = () => {
      if (next === authorQuery) return;
      authorQuery = next;
      resetList();
    };
    if (immediate) commit();
    else searchTimer = setTimeout(commit, 180);
  }
  searchInput.addEventListener("input", () => applySearch(searchInput.value, false));
  searchInput.addEventListener("search", () => applySearch(searchInput.value, true));
  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    applySearch("", true);
    searchInput.focus({ preventScroll: true });
  });

  // switching the order starts the wall over from the server
  const sortButtons = [...root.querySelectorAll("[data-sort]")];
  const markSort = () => sortButtons.forEach((b) => b.classList.toggle("on", b.dataset.sort === sort));
  markSort();
  sortButtons.forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.sort === sort) return;
    sort = b.dataset.sort;
    try { localStorage.setItem("wall-sort", sort); } catch {}
    markSort();
    resetList();
  }));

  // Masonry by hand: each note goes to the shortest column, so older notes loading in (or a new
  // one arriving) never reshuffle what you are reading, and the newest read left to right.
  const columnCount = () => Math.max(1, Math.min(4, Math.floor((elCork.clientWidth - 20) / (innerWidth < 640 ? 160 : 220))));
  const shortest = () => columns.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a));
  function place(n, where) {
    const el = card(n);
    const old = cards.get(n.id);
    cards.set(n.id, el);
    if (old?.isConnected) old.replaceWith(el); // an edited note stays where it was
    else shortest()[where](el);
    el.classList.toggle("long", el.querySelector(".text").scrollHeight > el.querySelector(".text").clientHeight + 2);
    return el;
  }
  function layout() {
    columns = Array.from({ length: columnCount() }, () => $("div", "col"));
    elNotes.replaceChildren(...columns);
    cards.clear();
    [...notes.values()].sort(inOrder).forEach((n) => place(n, "append"));
    status();
  }
  let loadErr = "";
  function status() {
    elEmpty.textContent = loadErr || (authorQuery ? `no notes found for "${authorQuery}"` : "the wall is empty. be the first.");
    elEmpty.hidden = notes.size > 0 || loading;
    searchStatus.hidden = !authorQuery;
    if (authorQuery) {
      searchStatus.textContent = loading && !notes.size ? "searching…" : (loadErr && !notes.size ? loadErr : `${notes.size}${more ? "+" : ""} found`);
    }
    const n = Math.max(total | 0, previewNotes.size);
    elCount.textContent = n ? `${n.toLocaleString()} ${n === 1 ? "note" : "notes"}` : "";
    paintCork([...previewNotes.values()].sort(newestFirst));
  }
  new ResizeObserver(() => open && columns.length !== columnCount() && layout()).observe(elCork);

  async function load() {
    if (loading || !more) return;
    loading = true;
    loadErr = "";
    if (authorQuery) status();
    const mine = round;
    const query = authorQuery;
    try {
      const key = wallKey(); // tells the server which notes are yours, and which you liked
      const params = new URLSearchParams({ sort });
      if (query) params.set("author", query);
      if (cursor) params.set("after", cursor);
      const r = await fetch(`/api/notes?${params}`, key ? { headers: { "X-Wall-Key": key } } : {});
      const body = await r.json().catch(() => ({}));
      if (mine !== round) return;
      if (!r.ok) throw new Error(body.error || "could not load notes");
      cursor = body.next;
      more = !!body.next;
      total = body.total;
      loading = false;
      for (const n of body.notes || []) {
        syncMine(n, { strict: true });
        if (!query) previewNotes.set(n.id, n);
        if (notes.has(n.id)) continue;
        notes.set(n.id, n);
        if (open) place(n, "append");
      }
    } catch (x) {
      if (mine !== round) return;
      loading = false;
      more = false;
      loadErr = x?.message || "could not load notes";
    }
    status();
    // a tall screen can show the whole first page: keep going until the cork is full
    if (open && more && elCork.scrollHeight <= elCork.clientHeight + 200) load();
  }
  // older notes as you scroll down
  new IntersectionObserver((e) => e[0].isIntersecting && open && load(), { root: elCork, rootMargin: "300px" })
    .observe(root.querySelector(".more"));

  // deleting asks first, on a note of its own
  let deleting = null;
  function askDelete(n) {
    deleting = n;
    confirm.querySelector("blockquote").textContent = n.text.length > 140 ? n.text.slice(0, 140) + "…" : n.text;
    confirm.querySelector(".ask").dataset.color = n.color;
    confirm.querySelector(".err").textContent = "";
    confirm.hidden = false;
  }
  confirm.querySelector(".cancel").addEventListener("click", () => (confirm.hidden = true));
  confirm.addEventListener("click", (e) => e.target === confirm && (confirm.hidden = true));
  confirm.querySelector(".danger").addEventListener("click", async () => {
    const n = deleting;
    if (!n) return;
    const headers = {};
    if (n.mine) headers["X-Wall-Key"] = wallKey();
    else try { headers.Authorization = "Bearer " + (localStorage.getItem("admin-password") || ""); } catch {}
    const box = confirm.querySelector(".ask");
    box.classList.add("busy");
    try {
      const r = await fetch("/api/notes/" + n.id, { method: "DELETE", headers });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "could not delete it, try again");
      confirm.hidden = true;
      onNoteDeleted(n.id);
    } catch (x) {
      confirm.querySelector(".err").textContent = x.message;
    }
    box.classList.remove("busy");
  });

  async function claim(n) {
    let password = "";
    try { password = localStorage.getItem("admin-password") || ""; } catch {}
    const r = await fetch(`/api/notes/${n.id}/claim`, { method: "POST", headers: { Authorization: "Bearer " + password, "X-Wall-Key": wallKey(true) } });
    const body = await r.json().catch(() => ({}));
    if (r.ok) return onNoteEdited(body.note);
    const el = cards.get(n.id)?.querySelector(".acts button");
    if (el) el.textContent = body.error || "could not claim";
  }

  // the composer writes a new note, or edits one of yours
  function openCompose(n) {
    editing = n ? n.id : null;
    // a fresh note starts on a random paper (never the one you used last), so the wall gets its colours by itself
    if (!n && !draft.text) {
      const others = Object.keys(COLORS).filter((c) => c !== draft.color);
      draft.color = others[Math.floor(Math.random() * others.length)];
    }
    area.value = n ? n.text : draft.text;
    setColor(n ? n.color : draft.color);
    form.querySelector(".pin-it").textContent = n ? "save" : "pin it";
    err.textContent = "";
    updateLeft();
    compose.hidden = false;
    area.focus({ preventScroll: true });
  }
  function closeCompose() {
    if (!editing) draft = { text: area.value, color };
    compose.hidden = true;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = area.value.trim();
    if (!text) return area.focus({ preventScroll: true });
    err.textContent = "";
    form.classList.add("busy");
    try {
      const r = await fetch("/api/notes" + (editing ? "/" + editing : ""), {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, color, name: getName(), gender: getGender(), key: wallKey(true), ...(!editing && getSession() && { session: getSession() }) }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "could not pin it, try again");
      compose.hidden = true;
      if (editing) onNoteEdited(body.note);
      else {
        draft = { text: "", color };
        onNote(body.note, body.total);
        elCork.scrollTop = 0;
      }
    } catch (x) {
      err.textContent = x.message;
    }
    form.classList.remove("busy");
  });
  root.querySelector(".write").addEventListener("click", () => openCompose(null));
  form.querySelector(".cancel").addEventListener("click", closeCompose);
  root.querySelector(".close").addEventListener("click", () => close());
  // a click outside closes that layer (a note being written is kept for next time)
  root.addEventListener("click", (e) => e.target === root && close());
  compose.addEventListener("click", (e) => e.target === compose && closeCompose());
  zoom.addEventListener("click", () => (zoom.hidden = true));

  function show() {
    if (open) return;
    open = true;
    root.hidden = false;
    document.activeElement?.blur?.();
    layout(); // also refreshes every "x min ago"
    if (!notes.size || (more && elCork.scrollHeight <= elCork.clientHeight + 200)) load();
  }
  function close() {
    open = false;
    root.hidden = true;
    zoom.hidden = true;
    confirm.hidden = true;
    if (!repliesOver.hidden) closeReplies();
    if (!compose.hidden) closeCompose();
  }

  // live, from the room's WebSocket (and our own note, from the POST: whichever comes first)
  function onNote(n, count) {
    if (count) total = count;
    syncMine(n);
    previewNotes.set(n.id, n);
    if (matchesAuthor(n, authorQuery)) {
      if (!notes.has(n.id)) {
        notes.set(n.id, n);
        if (open) place(n, "prepend").classList.add("new");
      } else if (n.mine && !notes.get(n.id).mine) onNoteEdited(n); // the broadcast got here before our own answer
    }
    status();
  }
  function onNoteEdited(n) {
    const oldPrev = previewNotes.get(n.id);
    const mergedPrev = oldPrev ? { ...n, mine: n.mine || (oldPrev.mine && !n.open), liked: oldPrev.liked, replies: n.replies ?? oldPrev.replies } : n;
    if (oldPrev) previewNotes.set(n.id, mergedPrev);
    const old = notes.get(n.id);
    const merged = old ? { ...n, mine: n.mine || (old.mine && !n.open), liked: old.liked, replies: n.replies ?? old.replies } : mergedPrev;
    syncMine(merged);
    if (old) {
      if (!matchesAuthor(merged, authorQuery)) {
        notes.delete(n.id);
        cards.get(n.id)?.remove();
        cards.delete(n.id);
      } else {
        notes.set(n.id, merged);
        if (open) place(merged);
      }
    } else if (authorQuery && matchesAuthor(merged, authorQuery)) {
      notes.set(n.id, merged);
      if (open) place(merged, "prepend");
    }
    if (activeReplyNoteId === n.id && !repliesOver.hidden) {
      paintReplyHeader(n.id, merged);
    }
    status();
  }
  function onNoteDeleted(id, count) {
    if (count != null) total = count;
    else if (notes.has(id) || previewNotes.has(id)) total = Math.max(0, total - 1);
    notes.delete(id);
    previewNotes.delete(id);
    if (myNoteIds.delete(id)) saveMineIds();
    dismissNoteToasts(id);
    if (deleting?.id === id) confirm.hidden = true;
    if (editing === id && !compose.hidden) compose.hidden = true;
    if (!zoom.hidden && zoom.querySelector(".like")?.dataset.id === id) zoom.hidden = true;
    if (activeReplyNoteId === id && !repliesOver.hidden) closeReplies();
    cards.get(id)?.remove();
    cards.delete(id);
    status();
  }

  load(); // the board in town shows the latest notes
  // our name changed: the notes we wrote are signed again with it (only if this browser ever wrote one)
  function rename() {
    const key = wallKey();
    if (!key) return;
    fetch("/api/notes/name", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: getName(), gender: getGender(), key }),
    }).catch(() => {});
  }
  return { show, close, isOpen: () => open, rename, onNote, onNoteEdited, onNoteDeleted, onNoteLiked, onNoteReply, onNoteReplyDeleted, NEAR };
}
