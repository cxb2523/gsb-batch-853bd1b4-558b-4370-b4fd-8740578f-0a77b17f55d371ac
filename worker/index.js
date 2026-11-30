// Room server: one Durable Object for the game, everyone connected over WebSocket. Each connection is in
// one scene (/ws/<scene>) and sees that scene's players, local chat and seats; the rest (the global chat too) is shared.
// Protocol (JSON):
//   client -> server: { t: "hello", name, gender, color, cap, x, z, dir, key } | { t: "pos", x, z, dir, step, run }
//                     { t: "chat", text, scope } (scope "local": only this scene; anything else: every scene)
//                     | { t: "name", name } | { t: "gender", gender, cap }
//                     { t: "color", color }   (name colour: one of NAME_COLORS)
//                     { t: "sit", seat, n }   (bench seat 0..15, carousel horse 16..23, Ferris wheel gondola 24..31, roller coaster 32..36 while it waits at the station, tic-tac-toe chairs 37..38, or -1 to stand; n numbers the request)
//                     { t: "ttt", action: "move", cell, rev } | { t: "ttt", action: "rematch", rev }
//                     { t: "capy" }   (feed the capybara)
//                     { t: "stone", pts: [[x, z], ...] }   (a stone skipped on the pond: where it touched the water, 1 to 6)
//                     { t: "ground", on }   (sit on the ground, or get up)
//                     { t: "emote", e }   (an emote over your head: e is its number in src/emote-list.js)
//                     { t: "fish", on, x, z }   (your fishing line is out, the bobber at x, z; or back in)
//                     { t: "cat", id }   (feed one of the town cats)
//                     { t: "github-start" }   (log in with GitHub: ask for a code to type at github.com/login/device)
//                     { t: "github-poll" }   (has the player typed the code yet?)
//                     { t: "github", session }   (on reconnect: the session a login gave this browser)
//                     { t: "github-out" }   (forget that session)
//                     accounts, profiles, friends and private chat: see worker/social.js
//                     { t: "rps", action, ... }   (rock, paper, scissors with someone nearby: see worker/rps.js)
//                     { t: "radio", idx, password }   (admin)
//                     { t: "auth", password, quiet }   (admin login: admin-ok or an error; quiet = on reconnect, no admin-ok)
//                     { t: "who", id, password }   (admin: who is this player)
//                     { t: "mod", action: "kick"|"ban"|"unban", id, password }   (admin)
//                     "ping" -> edge auto-responds "pong" (without waking the Durable Object)
//   server -> client: { t: "you", id, v, now, token } (now: the room's clock, for what everyone must see at the same moment;
//                                                     token: only this connection knows it, for /api/leave) | { t: "state", players: [...] }
//                     { t: "joined", player } | { t: "left", id } | { t: "pos", ... }
//                     { t: "chat", id, name, color, text, at, scope } (scope "global"|"local")
//                     { t: "name", id, name } | { t: "color", id, color }
//                     { t: "gender", id, gender, cap } | { t: "radio", command } | { t: "error", msg }
//                     { t: "stone", id, pts }   (that player skipped a stone; the clients animate it)
//                     { t: "ground", id, on }   (that player sat on the ground or got up)
//                     { t: "emote", id, e }   (that player popped an emote; only relayed, never kept)
//                     { t: "fish", id, fish }   (that player's line: [x, z] of the bobber, or null when it is in)
//                     { t: "hold", item }   (what you hold: 0 nothing, 1 laptop, 2 coffee, 3 book, 4 cigarette; the client decides when it shows)
//                     { t: "seat", id, seat, n }   (who sits where; n only on a correction to the sender)
//                     { t: "ttt", game }
//                     { t: "capy", at, until, lost, phrase }   (the capybara was fed: it sits from at to until, room clock;
//                                                               lost = all its sitting before; phrase picks what it says.
//                                                               Also sent on join, without phrase)
//                     { t: "cat", id, at, until, lost, phrase }   (same clock-pause feeding state, per cat id)
//                     { t: "cat-ride", id, playerId, at, until, phrase }   (the room picked a player for that cat to
//                                                               sit on their head from at to until; playerId null ends it early.
//                                                               Starts after feeding (65% chance) or on the heartbeat lottery; at most 1 cat per player. Also sent on join, without phrase)
//                     { t: "owl", id, playerId, at, until }   (the room sent that owl to sit on a player's head from at to
//                                                               until; playerId null ends it early. Only the server sends it,
//                                                               also on join. Between visits the owls perch by the room clock)
//                     { t: "github-code", code, url, every, until }   (type code at url; ask again every `every` seconds)
//                     { t: "github-ok", session, login, prs } | { t: "github-fail", msg } | { t: "github-out" }
//                     { t: "account", ... } | { t: "acct", id, n } | { t: "profile", ... } | { t: "friends", ... } | { t: "dm", ... }
//                                                 (accounts, friends and private chat: worker/social.js; players and chat also carry n)
//                     { t: "contrib", id, prs }   (that player is a contributor with prs merged pull requests;
//                                                  players and chat also carry prs)
//                     { t: "history", scope, messages: [{ id, name, text, at }] } (on join: one per scope)
//                     { t: "notice", msg } | { t: "rename", name } (your name was refused)
//                     { t: "who", id, tag, names, sameTag } (admin only)
//                     { t: "kicked", msg } (the server closes you; don't reconnect)
//                     { t: "replaced" } (the same browser entered again, in another tab: the server closes this
//                                        one; don't reconnect until the player asks to play here)
//                     { t: "admin", id } (that player logged in as admin; players and chat also carry admin: true)
//   POST /api/leave   { id, token } (pagehide beacon: closes that socket immediately using its per-connection token)
//
// Security (the client is public, so nothing coming from it is trusted):
//  - max message size, per-connection rate limit, max players per room
//  - admin password only on the server (ADMIN_PASSWORD secret), constant-time compare,
//    few attempts per connection
//  - allowed origins (ALLOWED_ORIGINS) so other sites can't use this server
//  - per IP: few connections, shared chat budget, admin lockout, progressive mute for spam
//  - all text is stripped of control characters and truncated; numbers finite and clamped
//  - word filter: bad names refused, bad chat words become "lobba" (worker/moderation.js)
//  - admin kick (short IP ban) and ban (long IP ban), kept in storage
//
// Message wall (HTTP, a note is too long for a WebSocket frame): notes kept forever in this room's storage,
// one key per note ("note:<time>-<id>"), so there is no limit on how many.
//   GET /api/notes?sort=top|new&author=<q>&after=<cursor>  NOTES_PAGE at a time; the answer's `next` is the cursor of the next page.
//                                  new: newest first. top: most liked first (newest first among equals), then the rest
//   POST /api/notes/<id>/like { key, on }  like or unlike: one like per wall key, at most LIKES_PER_IP per IP on a note
//   GET /api/notes/<id>/replies    replies to a note in chronological order (fetched when the modal opens)
//   POST /api/notes/<id>/replies { name, gender, text, key }  reply to a note (same cleaning, filter, no links)
//   DELETE /api/notes/<id>/replies/<replyId>  the reply writer (X-Wall-Key) or the admin
//   POST /api/notes { name, gender, text, color, key }  one per NOTE_EVERY_MS per IP, banned IPs refused,
//                                                  same cleaning and word filter as names and chat, no links
//   PATCH /api/notes/<id> { text, color, key }  the writer edits their note
//   PATCH /api/notes/name { name, gender, key }  the writer changed their name: their notes take the new one
//     ("owned:<owner hash>" lists the ids of each wall key's notes; built from a scan the first time)
//   POST /api/notes/<id>/claim  the admin takes a note nobody owns (written before wall keys existed)
//   DELETE /api/notes/<id>  the writer (X-Wall-Key header) or the admin (password in the Authorization header)
// A note belongs to whoever holds its "wall key" (random, kept in the writer's browser; the note stores its hash).
// New, edited and deleted notes (and replies) also go out on the WebSocket:
//   { t: "note", note } | { t: "note-edit", note } | { t: "note-del", id } | { t: "note-like", id, likes }
//   { t: "note-reply", noteId, reply, replies } | { t: "note-reply-del", noteId, replyId, replies }
// Likes: the note carries its count ("likes"); who liked it is "likes:<note id>" ({ wall key hash: IP tag }, never
// the IP); "top:<count>:<note id>" is the index the top order is read from (only notes with a like are in it).
//
// Stats (Workers Analytics Engine, dataset "lofi_lobby"): one data point per join, leave and chat.
// No IP, name or chat text is stored: a visitor is a hash of IP + day, only good for counting uniques.
//   blob1 event ("join"|"leave"|"chat"), blob2 gender, blob3 country, blob4 visitor
//   double1 players online, double2 seconds in the room (leave)
// /api/stats (admin password in the Authorization header) reads them back through the SQL API
// (CF_ACCOUNT_ID and CF_API_TOKEN secrets) for public/stats.html.

const MAX_PLAYERS = 100;
// Scenes (src/scenes.js) share this one object: a connection carries its scene ("room") and only sees
// that scene's players, local chat and seats. Accounts, friends, private chat, the global chat, bans,
// limits per IP, the wall and the radio are the same everywhere, which is why the scenes are not
// separate objects.
const roomOf = (p) => (ROOMS.includes(p?.room) ? p.room : HOME); // a socket from before scenes has none: the town
const SCENE_SEATS = { lago: 14 }; // the swing, two benches and two picnic tables (src/lake-layout.js)
const seatsIn = (room) => (room === HOME ? MAX_SEATS : SCENE_SEATS[room] | 0);
const TOWN_ONLY = ["capy", "cat", "ttt"]; // the capybara, cats and tic-tac-toe table live in the town (stones and fishing: any water)
const MAX_BYTES = 1024;
const COORD_LIMIT = 500;
const ADMIN_ATTEMPTS = 20; // per IP, then locked for ADMIN_LOCK_MS (the "other" rate limit already caps tries at ~1/s)
const ADMIN_LOCK_MS = 60_000;
const MAX_SEATS = TTT_SEAT_O + 1; // bench seats 0..15 (bench * 2 + side), carousel horses 16..23, Ferris wheel gondolas 24..31, roller coaster 32..36, tic-tac-toe chairs 37..38
// The roller coaster runs in cycles by the room's clock (src/roller-coaster.js): it waits at the station
// for BOARD_MS, then rides for RIDE_MS. Its seats can be taken only while it waits (plus a little for the trip).
const COASTER_SEATS = [32, 37];
const COASTER_BOARD_MS = 12_000;
const COASTER_CYCLE_MS = COASTER_BOARD_MS + 30_000;
const COASTER_LATE_MS = 1_500;
const coasterBoarding = (now) => now % COASTER_CYCLE_MS < COASTER_BOARD_MS + COASTER_LATE_MS;
const MAX_PER_IP = 3; // tabs/devices behind one IP
const KICK_MS = 10 * 60_000; // kick = a short ban, so the client's auto-reconnect doesn't undo it
const BAN_MS = 7 * 24 * 60 * 60_000;
// chat history for people who just arrived: last few messages, only recent ones, never the IP
const HISTORY_SIZE = 30;
const HISTORY_MS = 2 * 60 * 60_000;
// admin sees a short tag per IP (never the IP) and the names used from it in the last hours
const NAMES_KEEP = 10;
const NAMES_MS = 6 * 60 * 60_000;
// progressive mute: each spam strike mutes for longer; strikes are forgotten after STRIKE_RESET_MS quiet
const MUTE_STEPS_MS = [0, 15_000, 60_000, 5 * 60_000, 30 * 60_000]; // first strike is only a warning
const STRIKE_RESET_MS = 30 * 60_000;
const REPEAT_LIMIT = 3; // the same text more than this many times in a row...
const REPEAT_WINDOW_MS = 30_000; // ...inside this window counts as spam
// message wall
const NOTE_BYTES = 12_000; // request body: NOTE_MAX characters of any alphabet, plus the JSON around them
const NOTE_EVERY_MS = 60_000; // one note per minute per IP
const NOTES_PAGE = 30;
const NOTE_EDIT_EVERY_MS = 5_000;
const NOTE_COLORS = ["cream", "yellow", "pink", "blue", "green", "lilac"];
const REPLY_BYTES = 4_000;
const SEARCH_SCAN_BATCH = 100;
const SEARCH_SCAN_ROUNDS = 50; // bounded scan per paged author-search request (up to 5,000 entries)
// the capybara: fed, it sits for a while, and then walks a little before it can be fed again
const CAPY_SIT_MS = 6000;
const CAPY_REST_MS = 3000;
// cats: same clock-pause sync per id so multiple cats can be added from config
const CAT_IDS = ["black", "orange", "calico", "tuxedo", "siamese"];
const CAT_SIT_MS = 6000;
const CAT_REST_MS = 3000;
// feeding has a 65% chance to climb onto the feeder's head after eating; the heartbeat lottery also picks idle cats
// and staggers their jumps organically across the 60s heartbeat window
const CAT_RIDE_MS = 18_000;
const CAT_RIDE_EVERY_MS = 90_000;
const CAT_RIDE_CHANCE = 0.65;
const CAT_FEED_RIDE_CHANCE = 0.65;
const CAT_RIDE_STAGGER_MS = 52_000;
// owls: the same lottery, each waiting less since there are fewer of them than cats
const OWL_IDS = ["brown", "snowy"];
const OWL_VISIT_MS = 15_000;
const OWL_VISIT_EVERY_MS = (CAT_RIDE_EVERY_MS * OWL_IDS.length) / CAT_IDS.length;
const LIKES_PER_IP = 3; // on one note: a house can share an IP, a like farm can't hide behind fresh wall keys
const LIKES_MAX = 2000; // likers kept per note (one storage value)
const NOTE_ID = /^note:\d{15}-[a-z0-9]{6}$/;
const AFTER_EVERY_NOTE = "note:999999999999999-zzzzzz"; // a cursor above every note id
const topKey = (likes, id) => `top:${String(likes).padStart(6, "0")}:${id}`;
// rate buckets: capacity, refill per second
const RATES = { pos: [30, 20], chat: [8, 1], emote: [5, 1.5], sit: [20, 6], ttt: [15, 4], like: [30, 0.5], reply: [6, 0.2], wallSearch: [20, 1], github: [4, 1 / 30], social: [20, 2], typing: [2, 0.4], "typing-stop": [10, 2], other: [10, 1] };
// accounts, profiles, friends and private chat (worker/social.js); a private message spends the chat budget
const SOCIAL = ["profile", "friend", "friends", "bio", "links", "profile-like", "dm-open", "dm-read", "chat-invite", "chat-accept"];
// contributors: a player proves their GitHub login (OAuth device flow, GITHUB_CLIENT_ID) and the room counts
// their merged pull requests in GITHUB_REPO. GitHub's token is used once and never kept: the browser gets a
// random session of the room's own, stored here only as a hash.
const GH_WEB = "https://github.com";
const GH_API = "https://api.github.com";
const GH_HEADERS = { Accept: "application/json", "User-Agent": "lofi-lobby" };
const GH_SESSION = /^[a-f0-9]{48}$/;
const GH_LOGIN = /^[a-z0-9-]{1,39}$/;
const GH_REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const GH_COUNTS_FRESH_MS = 6 * 3600_000; // the counts are read again after this long
const GH_RETRY_MS = 10 * 60_000; // and after a failed read, not before this
const GH_PAGES = 10; // closed pull requests read, 100 a page
const sessionKey = async (session) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("github|" + session));
  return "gh:" + [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const HEARTBEAT_CHECK_MS = 60_000;
const HEARTBEAT_TIMEOUT_MS = 120_000; // > 60s background tab timer throttling
// the random id a browser keeps for itself and sends on hello: one character per browser
const PLAYER_KEY = /^[a-z0-9-]{16,64}$/i;
const HELLO_TIMEOUT_MS = 15_000; // pre-hello sockets cannot hold room slots via edge pings
const LEAVE_BYTES = 256;

// RFC 6455 forbids passing reserved close codes (1005, 1006, 1015) to ws.close()
function safeClose(ws, code = 1000, reason = "") {
  const c = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
  try { ws.close(c, typeof reason === "string" ? reason.slice(0, 123) : ""); } catch {}
}

import { badName, cleanChat, hasLink, normalize } from "./moderation.js";
import { TTT_SEAT_X, TTT_SEAT_O, isTttSeat, createGame, syncSeats, applyMove, requestRematch } from "./tictactoe.js";
import { GLOBAL, HOME, ROOMS, historyKey, roomOfPath } from "./rooms.js";
import { emoteIndex } from "../src/emote-list.js";
import { MAX_REPLIES, NOTE_LINES, NOTE_MAX, REPLY_LINES, REPLY_MAX, cleanAuthorQuery, cleanLines, pageNewNotes, pageTopNotes, renamedNotes, shownEntry, wallName } from "./notes.js";
import { installSocial } from "./social.js";
import { installRps } from "./rps.js";
import { Accounts, primaryEmail } from "./accounts.js";

const DIRS = ["down", "up", "left", "right"];
const cleanText = (s, max) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
// like cleanText, but keeps line breaks (at most 2 in a row)
const cleanNote = (s) => cleanLines(s, NOTE_MAX, NOTE_LINES);
const cleanReply = (s) => cleanLines(s, REPLY_MAX, REPLY_LINES);
// Whose note is it: the browser keeps a random "wall key" and sends it with a note; the note stores only
// its SHA-256, which never leaves the server. Showing the key again proves you wrote it (edit, delete).
async function ownerOf(key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("wall|" + key));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// a note or reply as the browser sees it: never the owner hash, only "mine" for the one asking
// (and "open" for a legacy note nobody owns: the admin can claim those)
// the account that wrote a note or reply: from the browser's login session, looked up in D1, never a
// number the client sends. Guests (and a database that doesn't answer) sign without one.
async function writerAccount(accounts, session) {
  if (typeof session !== "string" || !GH_SESSION.test(session) || !accounts?.on) return null;
  try {
    const a = await accounts.session(await sessionKey(session));
    return Number.isSafeInteger(a?.n) ? a.n : null;
  } catch {
    return null;
  }
}
const shown = (id, note, asking) => shownEntry(id, note, asking, { includeOpen: true });
const shownReply = (id, reply, asking) => shownEntry(id, reply, asking);
const number = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, n)) : 0;
};
const gender = (g) => (g === "female" ? "female" : "male");
// name colours: the client sends a name from this list, never a CSS value ("" = the default colour).
// Each browser paints it with its own hex for that name (NAME_COLORS in src/main.js).
const NAME_COLORS = ["coral", "peach", "lime", "mint", "aqua", "sky", "lilac", "orchid", "pink", "rose"];
const nameColor = (c) => (NAME_COLORS.includes(c) ? c : "");
// which of the 5 cap colours a trainer wears (0 red, 1 blue, 2 green, 3 pink, 4 white), or -1 when the
// client said none: each trainer then keeps its own (the male's red cap, the female's white beanie)
const cap = (c) => (Number.isInteger(c) && c >= 0 && c < 5 ? c : -1);

// constant-time compare (timing doesn't leak how many characters match)
function equal(a, b) {
  const ea = new TextEncoder().encode(String(a));
  const eb = new TextEncoder().encode(String(b));
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

async function visitorOf(ip) {
  const day = new Date().toISOString().slice(0, 10);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip + "|" + day));
  return [...new Uint8Array(hash).slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// last 30 days, answered by the Analytics Engine SQL API
const STATS_QUERIES = {
  daily: `SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval) AS joins, COUNT(DISTINCT blob4) AS visitors, MAX(double1) AS peak
          FROM lofi_lobby WHERE blob1 = 'join' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY day ORDER BY day`,
  sessions: `SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval * double2) / SUM(_sample_interval) AS avgSeconds
          FROM lofi_lobby WHERE blob1 = 'leave' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY day ORDER BY day`,
  chat: `SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval) AS messages
          FROM lofi_lobby WHERE blob1 = 'chat' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY day ORDER BY day`,
  hours: `SELECT toHour(timestamp) AS hour, SUM(_sample_interval) AS joins
          FROM lofi_lobby WHERE blob1 = 'join' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY hour ORDER BY hour`,
  countries: `SELECT blob3 AS country, COUNT(DISTINCT blob4) AS visitors
          FROM lofi_lobby WHERE blob1 = 'join' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY country ORDER BY visitors DESC LIMIT 12`,
  genders: `SELECT blob2 AS gender, SUM(_sample_interval) AS joins
          FROM lofi_lobby WHERE blob1 = 'join' AND timestamp > NOW() - INTERVAL '30' DAY GROUP BY gender`,
};

// one finished day, for the archive (Analytics Engine keeps only 3 months)
const dayQuery = (day) => `SELECT blob1 AS event, SUM(_sample_interval) AS n, COUNT(DISTINCT blob4) AS visitors,
  MAX(double1) AS peak, SUM(_sample_interval * double2) AS seconds
  FROM lofi_lobby WHERE timestamp >= toDateTime('${day} 00:00:00') AND timestamp < toDateTime('${day} 00:00:00') + INTERVAL '1' DAY
  GROUP BY event`;

// Measured by Cloudflare since launch (the API allows about 31 days back): Worker requests per day (with assets
// served before the Worker, almost all are WebSocket connections: page loads and reconnects) and the most
// WebSockets open at once on the Durable Object (peak online, from before the game logged its own stats).
const CONNECTIONS_QUERY = `query ($account: String!, $since: Date!) { viewer { accounts(filter: { accountTag: $account }) {
  workersInvocationsAdaptive(limit: 100, filter: { scriptName: "lofi-lobby", date_geq: $since }, orderBy: [date_ASC]) {
    sum { requests } dimensions { date } }
  durableObjectsPeriodicGroups(limit: 100, filter: { date_geq: $since }, orderBy: [date_ASC]) {
    max { activeWebsocketConnections } dimensions { date } } } } }`;

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.buckets = new Map(); // "ip|type" or "ws-id|type" -> { tokens, at } (in memory)
    this.noteEdits = new Map(); // ip -> time of the last note edit (in memory)
    this.spam = new Map(); // ip -> { strikes, mutedUntil, lastStrike, lastText, lastAt }
    this.leftSockets = new WeakSet();
    this.tttQueue = Promise.resolve();
    this.ghBusy = new Set(); // player ids with a GitHub call in flight
    this.ghTriedAt = 0; // last read of the pull requests, good or bad
    // accounts and sessions, in D1; the repository's owner is account 0
    this.accounts = new Accounts(env.DB, state.storage, String(env.GITHUB_REPO || "").split("/")[0].toLowerCase());
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  openSockets() {
    return this.state.getWebSockets().filter((ws) => {
      if (ws.readyState !== 1) return false;
      const p = ws.deserializeAttachment();
      return !p?.left;
    });
  }

  stat(event, p, extra = []) {
    try {
      this.env.STATS?.writeDataPoint({
        indexes: [event],
        blobs: [event, p.gender || "", p.country || "", p.visitor || ""],
        doubles: [this.openSockets().length, ...extra],
      });
    } catch {}
  }

  async stats(req) {
    const ip = req.headers.get("CF-Connecting-IP") || "local";
    const password = (req.headers.get("Authorization") || "").replace(/^Bearer /, "");
    const check = await this.checkAdmin(ip, password);
    if (!check.ok) return Response.json({ error: check.msg }, { status: 401 });
    if (!this.env.CF_ACCOUNT_ID || !this.env.CF_API_TOKEN) return Response.json({ error: "stats not set up" }, { status: 501 });
    const out = { online: this.openSockets().length };
    await Promise.all(Object.entries(STATS_QUERIES).map(async ([key, sql]) => {
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
        method: "POST", headers: { Authorization: `Bearer ${this.env.CF_API_TOKEN}` }, body: sql,
      });
      out[key] = r.ok ? (await r.json()).data : [];
      if (!r.ok) out.errors = [...(out.errors || []), key + ": " + (await r.text()).slice(0, 200)];
    }));
    try { out.connections = await this.connections(); } catch (e) { out.connections = []; (out.errors ||= []).push("connections: " + e.message); }
    // connections: archived days under the live ~31 days
    const live = new Set(out.connections.map((c) => c.day));
    out.archive = [...(await this.state.storage.list({ prefix: "day:" }))].map(([k, v]) => ({ day: k.slice(4), ...v }));
    for (const a of out.archive) if (a.connections != null && !live.has(a.day)) out.connections.push({ day: a.day, requests: a.connections, peak: a.cfPeak || 0 });
    return Response.json(out, { headers: { "Cache-Control": "no-store" } });
  }

  // ---- message wall ----
  async notes(req) {
    const url = new URL(req.url);
    const ip = req.headers.get("CF-Connecting-IP") || "local";
    const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    const path = url.pathname.replaceAll("%3A", ":");
    const del = path.match(/^\/api\/notes\/(note:\d{15}-[a-z0-9]{6})$/);
    if (req.method === "GET" && path === "/api/notes") {
      const top = url.searchParams.get("sort") === "top";
      const given = url.searchParams.get("after") || "";
      const author = cleanAuthorQuery(url.searchParams.get("author"));
      if (author && !this.allowed({ ip }, "wallSearch")) return json({ error: "slow down" }, 429);
      const cursor = NOTE_ID.test(given) || (top && /^top:\d{6}:note:\d{15}-[a-z0-9]{6}$/.test(given)) ? given : null;
      const owner = await ownerOf(req.headers.get("X-Wall-Key"));
      const { page, next } = top ? await this.topNotes(cursor, author) : await this.newNotes(cursor, author);
      // which of these the one asking has liked
      const mine = owner && page.some(([, n]) => n.likes > 0) ? await this.state.storage.get(page.map(([id]) => "likes:" + id)) : null;
      const notes = page.map(([id, n]) => ({ ...shown(id, n, owner), ...(mine?.get("likes:" + id)?.[owner.slice(0, 16)] && { liked: true }) }));
      return json({ notes, next, total: await this.noteCount() });
    }
    // replies to a note: fetched lazily when its modal opens, stored separately as "reply:<noteId>:<replyId>"
    const repliesMatch = path.match(/^\/api\/notes\/(note:\d{15}-[a-z0-9]{6})\/replies$/);
    if (req.method === "GET" && repliesMatch) {
      const noteId = repliesMatch[1];
      const owner = await ownerOf(req.headers.get("X-Wall-Key"));
      const [note, list, likedMap] = await Promise.all([
        this.state.storage.get(noteId),
        this.state.storage.list({ prefix: "reply:" + noteId + ":" }),
        owner ? this.state.storage.get("likes:" + noteId) : null,
      ]);
      if (!note) return json({ error: "this note is gone" }, 404);
      const prefixLen = ("reply:" + noteId + ":").length;
      const replies = [...list].map(([k, r]) => shownReply(k.slice(prefixLen), r, owner));
      const liked = !!(owner && note.likes > 0 && likedMap?.[owner.slice(0, 16)]);
      return json({ note: { ...shown(noteId, note, owner), ...(liked && { liked: true }) }, replies });
    }
    if (req.method === "POST" && repliesMatch) {
      const noteId = repliesMatch[1];
      const bytes = req.headers.get("Content-Length");
      if (!bytes || !(Number(bytes) > 0 && Number(bytes) <= REPLY_BYTES)) return json({ error: "reply too long" }, 413);
      const rawBody = await req.text();
      if (rawBody.length > REPLY_BYTES) return json({ error: "reply too long" }, 413);
      let m;
      try { m = JSON.parse(rawBody); } catch { return json({ error: "bad request" }, 400); }
      const raw = cleanReply(m?.text);
      if (!raw) return json({ error: "write something first" }, 400);
      if (hasLink(raw)) return json({ error: "links are not allowed on the wall" }, 400);
      const text = cleanChat(raw, REPLY_MAX);
      if (text === null) return json({ error: "reply blocked" }, 400);
      if (!this.allowed({ ip }, "reply")) return json({ error: "slow down" }, 429);
      const owner = await ownerOf(m.key);
      const at = Date.now();
      const prefix = "reply:" + noteId + ":";
      const [ban, note, existing] = await Promise.all([
        this.state.storage.get("ban:" + ip),
        this.state.storage.get(noteId),
        this.state.storage.list({ prefix, limit: MAX_REPLIES }),
      ]);
      if (ban > at) return json({ error: "you are banned" }, 403);
      if (!note) return json({ error: "this note is gone" }, 404);
      if (existing.size >= MAX_REPLIES) return json({ error: "this note has all the replies it can hold" }, 409);
      const replyId = `r:${String(at).padStart(15, "0")}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
      const n = await writerAccount(this.accounts, m.session);
      const reply = { name: wallName(m.name), gender: gender(m.gender), text, at, ...(owner && { owner }), ...(n != null && { n }) };
      await this.state.storage.put(prefix + replyId, reply);
      const [latestNote, allReplies] = await Promise.all([
        this.state.storage.get(noteId),
        this.state.storage.list({ prefix }),
      ]);
      if (!latestNote) {
        await this.state.storage.delete(prefix + replyId);
        return json({ error: "this note is gone" }, 404);
      }
      const replies = allReplies.size;
      await this.state.storage.put(noteId, { ...latestNote, replies });
      this.broadcast({ t: "note-reply", noteId, reply: shownReply(replyId, reply), replies });
      return json({ reply: shownReply(replyId, reply, owner), replies });
    }
    const delReply = path.match(/^\/api\/notes\/(note:\d{15}-[a-z0-9]{6})\/replies\/(r:\d{15}-[a-z0-9]{6})$/);
    if (req.method === "DELETE" && delReply) {
      const [, noteId, replyId] = delReply;
      const prefix = "reply:" + noteId + ":";
      const fullKey = prefix + replyId;
      const owner = await ownerOf(req.headers.get("X-Wall-Key"));
      const [ban, reply] = await Promise.all([this.state.storage.get("ban:" + ip), this.state.storage.get(fullKey)]);
      if (!reply) return json({ error: "this reply is gone" }, 404);
      const isOwner = Boolean(owner && reply.owner && equal(owner, reply.owner));
      if (!isOwner) {
        if (!req.headers.get("Authorization")) return json({ error: "this reply is not yours" }, 403);
        const check = await this.checkAdmin(ip, (req.headers.get("Authorization") || "").replace(/^Bearer /, ""));
        if (!check.ok) return json({ error: check.msg }, 401);
      } else if (ban > Date.now()) {
        return json({ error: "you are banned" }, 403);
      }
      await this.state.storage.delete(fullKey);
      const [latestNote, remaining] = await Promise.all([
        this.state.storage.get(noteId),
        this.state.storage.list({ prefix }),
      ]);
      const replies = remaining.size;
      if (latestNote) await this.state.storage.put(noteId, { ...latestNote, replies });
      this.broadcast({ t: "note-reply-del", noteId, replyId, replies });
      return json({ ok: true, replies });
    }
    // like or unlike a note. One like per wall key; the IP tag kept beside it caps how many one network can give
    const like = path.match(/^\/api\/notes\/(note:\d{15}-[a-z0-9]{6})\/like$/);
    if (req.method === "POST" && like) {
      if (!(Number(req.headers.get("Content-Length")) <= 200)) return json({ error: "bad request" }, 400);
      let m;
      try { m = JSON.parse(await req.text()); } catch { return json({ error: "bad request" }, 400); }
      const who = (await ownerOf(m?.key))?.slice(0, 16);
      if (!who) return json({ error: "bad request" }, 400);
      const tag = await this.tagOf(ip);
      if (!this.allowed({ ip }, "like")) return json({ error: "slow down" }, 429);
      const id = like[1];
      // nothing awaits anything but storage from here on, so two likes at once can't lose one
      const [ban, note, likers = {}] = await Promise.all([this.state.storage.get("ban:" + ip), this.state.storage.get(id), this.state.storage.get("likes:" + id)]);
      if (ban > Date.now()) return json({ error: "you are banned" }, 403);
      if (!note) return json({ error: "this note is gone" }, 404);
      const had = Object.hasOwn(likers, who);
      const on = m.on !== false;
      const was = note.likes | 0;
      if (on === had) return json({ likes: was, liked: had });
      if (on) {
        if (Object.values(likers).filter((t) => t === tag).length >= LIKES_PER_IP) return json({ error: "too many likes from this network" }, 429);
        if (Object.keys(likers).length >= LIKES_MAX) return json({ error: "this note has all the likes it can hold" }, 409);
        likers[who] = tag;
      } else delete likers[who];
      const likes = Object.keys(likers).length;
      await this.state.storage.delete([...(was ? [topKey(was, id)] : []), ...(likes ? [] : ["likes:" + id])]);
      await this.state.storage.put({ [id]: { ...note, likes }, ...(likes && { ["likes:" + id]: likers, [topKey(likes, id)]: 1 }) });
      this.broadcast({ t: "note-like", id, likes });
      return json({ likes, liked: on });
    }
    if (req.method === "POST" && url.pathname === "/api/notes") {
      // the body is read before any check, so nothing awaits between the rate check and its write
      // (two requests at once from one IP can't both pass)
      const bytes = req.headers.get("Content-Length");
      if (!bytes || !(Number(bytes) <= NOTE_BYTES)) return json({ error: "note too long" }, 413);
      let m;
      try { m = JSON.parse(await req.text()); } catch { return json({ error: "bad request" }, 400); }
      const raw = cleanNote(m?.text);
      if (!raw) return json({ error: "write something first" }, 400);
      if (hasLink(raw)) return json({ error: "links are not allowed on the wall" }, 400);
      const text = cleanChat(raw, NOTE_MAX);
      if (text === null) return json({ error: "note blocked" }, 400);
      const name = wallName(m.name);
      const at = Date.now();
      const lastKey = "note-at:" + ip;
      const [ban, last, count] = await Promise.all([this.state.storage.get("ban:" + ip), this.state.storage.get(lastKey), this.noteCount()]);
      if (ban > at) return json({ error: "you are banned" }, 403);
      const wait = (last || 0) + NOTE_EVERY_MS - at;
      if (wait > 0) return json({ error: `wait ${Math.ceil(wait / 1000)} s for the next note` }, 429);
      const owner = await ownerOf(m.key);
      const n = await writerAccount(this.accounts, m.session);
      const note = { name, gender: gender(m.gender), text, at, ...(n != null && { n }), color: NOTE_COLORS.includes(m.color) ? m.color : "cream", ...(owner && { owner }) };
      const id = `note:${String(at).padStart(15, "0")}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
      await this.state.storage.put({ [id]: note, [lastKey]: at, "note-count": count + 1 });
      if (owner) await this.ownNote(owner, id, true);
      this.broadcast({ t: "note", note: shown(id, note), total: count + 1 });
      return json({ note: shown(id, note, owner), total: count + 1 });
    }
    // the writer changed their name: every note of their wall key is signed with the new one
    if (req.method === "PATCH" && url.pathname === "/api/notes/name") {
      const bytes = req.headers.get("Content-Length");
      if (!bytes || !(Number(bytes) <= 1024)) return json({ error: "bad request" }, 413);
      let m;
      try { m = JSON.parse(await req.text()); } catch { return json({ error: "bad request" }, 400); }
      const owner = await ownerOf(m?.key);
      if (!owner) return json({ error: "bad request" }, 400);
      const now = Date.now();
      const wait = (this.noteEdits.get(ip) || 0) + NOTE_EDIT_EVERY_MS - now;
      if (wait > 0) return json({ error: `wait ${Math.ceil(wait / 1000)} s to edit again` }, 429);
      this.noteEdits.set(ip, now);
      if ((await this.state.storage.get("ban:" + ip)) > now) return json({ error: "you are banned" }, 403);
      const ids = await this.ownedNotes(owner);
      if (!ids.length) return json({ renamed: 0 });
      const notes = new Map();
      for (let i = 0; i < ids.length; i += 128) for (const e of await this.state.storage.get(ids.slice(i, i + 128))) notes.set(...e);
      const changed = [...renamedNotes(notes, owner, wallName(m.name), gender(m.gender))];
      for (let i = 0; i < changed.length; i += 128) await this.state.storage.put(Object.fromEntries(changed.slice(i, i + 128)));
      for (const [id, note] of changed) this.broadcast({ t: "note-edit", note: shown(id, note) });
      return json({ renamed: changed.length });
    }
    // the writer edits their own note: same cleaning as a new one, and a short wait between edits
    if (req.method === "PATCH" && del) {
      const bytes = req.headers.get("Content-Length");
      if (!bytes || !(Number(bytes) <= NOTE_BYTES)) return json({ error: "note too long" }, 413);
      let m;
      try { m = JSON.parse(await req.text()); } catch { return json({ error: "bad request" }, 400); }
      const owner = await ownerOf(m?.key);
      const raw = cleanNote(m?.text);
      if (!raw) return json({ error: "write something first" }, 400);
      if (hasLink(raw)) return json({ error: "links are not allowed on the wall" }, 400);
      const text = cleanChat(raw, NOTE_MAX);
      if (text === null) return json({ error: "note blocked" }, 400);
      const now = Date.now();
      const [ban, note] = await Promise.all([this.state.storage.get("ban:" + ip), this.state.storage.get(del[1])]);
      if (ban > now) return json({ error: "you are banned" }, 403);
      if (!note) return json({ error: "this note is gone" }, 404);
      if (!owner || !note.owner || !equal(owner, note.owner)) return json({ error: "this note is not yours" }, 403);
      const wait = (this.noteEdits.get(ip) || 0) + NOTE_EDIT_EVERY_MS - now;
      if (wait > 0) return json({ error: `wait ${Math.ceil(wait / 1000)} s to edit again` }, 429);
      this.noteEdits.set(ip, now);
      const edited = { ...note, text, color: NOTE_COLORS.includes(m.color) ? m.color : note.color, edited: now };
      await this.state.storage.put(del[1], edited);
      this.broadcast({ t: "note-edit", note: shown(del[1], edited) });
      return json({ note: shown(del[1], edited, owner) });
    }
    // Notes from before wall keys existed belong to nobody. The admin can take one (it becomes theirs to edit):
    // the only way left to tell whose it was is to ask, and the admin is who gets asked.
    const claim = path.match(/^\/api\/notes\/(note:\d{15}-[a-z0-9]{6})\/claim$/);
    if (req.method === "POST" && claim) {
      const check = await this.checkAdmin(ip, (req.headers.get("Authorization") || "").replace(/^Bearer /, ""));
      if (!check.ok) return json({ error: check.msg }, 401);
      const owner = await ownerOf(req.headers.get("X-Wall-Key"));
      const note = await this.state.storage.get(claim[1]);
      if (!note) return json({ error: "this note is gone" }, 404);
      if (!owner) return json({ error: "bad request" }, 400);
      if (note.owner) return json({ error: "this note already has an owner" }, 409);
      await this.state.storage.put(claim[1], { ...note, owner });
      await this.ownNote(owner, claim[1], true);
      return json({ note: shown(claim[1], { ...note, owner }, owner) });
    }
    if (req.method === "DELETE" && del) {
      // the writer (their wall key) or the admin (password, same lockout as everywhere)
      const owner = await ownerOf(req.headers.get("X-Wall-Key"));
      const note = await this.state.storage.get(del[1]);
      if (!(owner && note?.owner && equal(owner, note.owner))) {
        if (owner && !req.headers.get("Authorization")) return json({ error: "this note is not yours" }, 403);
        const check = await this.checkAdmin(ip, (req.headers.get("Authorization") || "").replace(/^Bearer /, ""));
        if (!check.ok) return json({ error: check.msg }, 401);
      }
      let total = await this.noteCount();
      if (await this.state.storage.delete(del[1])) await this.state.storage.put("note-count", (total = Math.max(0, total - 1)));
      await this.state.storage.delete(["likes:" + del[1], topKey(note?.likes | 0, del[1])]); // its likes go with it
      // its replies go with it too (chunked at 128 keys)
      const replyKeys = [...(await this.state.storage.list({ prefix: "reply:" + del[1] + ":" })).keys()];
      for (let i = 0; i < replyKeys.length; i += 128) await this.state.storage.delete(replyKeys.slice(i, i + 128));
      if (note?.owner) await this.ownNote(note.owner, del[1], false);
      this.broadcast({ t: "note-del", id: del[1], total });
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  }
  // a page of the wall, newest first: [[id, note], ...] and the cursor of the next page (null at the end)
  newNotes(cursor, author = "") {
    return pageNewNotes((o) => this.state.storage.list(o), {
      cursor,
      author,
      limit: NOTES_PAGE,
      batch: SEARCH_SCAN_BATCH,
      rounds: SEARCH_SCAN_ROUNDS,
    });
  }
  // most liked first: the liked notes in the order of the "top:" index, then the ones nobody liked, newest first.
  topNotes(cursor, author = "") {
    return pageTopNotes((o) => this.state.storage.list(o), (k) => this.state.storage.get(k), {
      cursor,
      author,
      limit: NOTES_PAGE,
      batch: SEARCH_SCAN_BATCH,
      rounds: SEARCH_SCAN_ROUNDS,
      afterAll: AFTER_EVERY_NOTE,
    });
  }
  // how many notes the wall holds (kept beside them, so nobody has to list them all)
  // the ids of one wall key's notes. Notes from before this list existed are found once, by reading the wall.
  async ownedNotes(owner) {
    const key = "owned:" + owner;
    let ids = await this.state.storage.get(key);
    if (!Array.isArray(ids)) {
      ids = [];
      for (const [id, note] of await this.state.storage.list({ prefix: "note:" })) if (note?.owner === owner) ids.push(id);
      // only a key that has notes gets a list: a made-up key must not leave anything in the room's storage
      if (ids.length) await this.state.storage.put(key, ids);
    }
    return ids;
  }
  async ownNote(owner, id, on) {
    const ids = await this.ownedNotes(owner); // a first write also takes in the older notes
    const next = on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id);
    if (next.length !== ids.length) await this.state.storage.put("owned:" + owner, next);
  }
  async noteCount() {
    let n = await this.state.storage.get("note-count");
    if (n == null) await this.state.storage.put("note-count", (n = (await this.state.storage.list({ prefix: "note:" })).size));
    return n;
  }

  async sql(query) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
      method: "POST", headers: { Authorization: `Bearer ${this.env.CF_API_TOKEN}` }, body: query,
    });
    if (!r.ok) throw new Error((await r.text()).slice(0, 200));
    return (await r.json()).data;
  }

  async connections() {
    const since = new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10);
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: CONNECTIONS_QUERY, variables: { account: this.env.CF_ACCOUNT_ID, since } }),
    });
    const body = await r.json();
    if (body.errors?.length) throw new Error(body.errors[0].message.slice(0, 200));
    const acc = body.data.viewer.accounts[0];
    const days = new Map();
    for (const x of acc.workersInvocationsAdaptive) days.set(x.dimensions.date, { day: x.dimensions.date, requests: x.sum.requests, peak: 0 });
    for (const x of acc.durableObjectsPeriodicGroups) {
      const d = days.get(x.dimensions.date) || { day: x.dimensions.date, requests: 0, peak: 0 };
      d.peak = Math.max(d.peak, x.max.activeWebsocketConnections);
      days.set(d.day, d);
    }
    return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  }

  // daily cron: keep every finished day (of the last 80) in storage, forever
  async archive() {
    // the wall's "last note" marks are only needed for a minute: don't keep IPs around
    const marks = await this.state.storage.list({ prefix: "note-at:" });
    const stale = [...marks].filter(([, at]) => at < Date.now() - NOTE_EVERY_MS).map(([k]) => k);
    for (let i = 0; i < stale.length; i += 128) await this.state.storage.delete(stale.slice(i, i + 128));
    if (!this.env.CF_ACCOUNT_ID || !this.env.CF_API_TOKEN) return;
    // Cloudflare's own count only goes ~31 days back, so it is archived too
    const today = new Date().toISOString().slice(0, 10);
    for (const c of await this.connections().catch(() => [])) {
      if (c.day >= today) continue;
      const key = "day:" + c.day;
      const saved = (await this.state.storage.get(key)) || {};
      if (saved.connections == null) await this.state.storage.put(key, { ...saved, connections: c.requests, cfPeak: c.peak });
    }
    for (let i = 80; i >= 1; i--) {
      const day = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      const saved = (await this.state.storage.get("day:" + day)) || {};
      if (saved.joins != null) continue;
      const rows = await this.sql(dayQuery(day));
      if (!rows.length) continue;
      const by = Object.fromEntries(rows.map((r) => [r.event, r]));
      const joins = Number(by.join?.n || 0), leaves = Number(by.leave?.n || 0);
      await this.state.storage.put("day:" + day, {
        ...saved, joins, visitors: Number(by.join?.visitors || 0), peak: Number(by.join?.peak || 0),
        avgSeconds: leaves ? Number(by.leave.seconds) / leaves : 0, messages: Number(by.chat?.n || 0),
      });
    }
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/stats") return this.stats(req);
    if (path.startsWith("/api/notes")) return this.notes(req);
    if (path === "/api/leave") return this.leaveByBeacon(req);
    if (path === "/internal/archive") { await this.archive(); return new Response("ok"); }
    if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const active = this.openSockets();
    if (active.length >= MAX_PLAYERS) return new Response("room is full", { status: 503 });
    const ip = req.headers.get("CF-Connecting-IP") || "local";
    // the scene this connection is in (the Worker sets the header from the path; anything else is the town)
    const room = roomOf({ room: req.headers.get("X-Room") });
    if ((await this.state.storage.get("ban:" + ip)) > Date.now()) return new Response("banned", { status: 403 });
    const sameIp = active.filter((w) => w.deserializeAttachment()?.ip === ip).length;
    if (sameIp >= MAX_PER_IP) return new Response("too many connections", { status: 429 });

    const [client, server] = Object.values(new WebSocketPair());
    const id = crypto.randomUUID().slice(0, 8);
    const leaveToken = crypto.randomUUID();
    const connectedAt = Date.now();
    // hibernation: the DO can sleep with connections open; each player's
    // state lives on its own socket (serializeAttachment)
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ id, leaveToken, connectedAt, name: "trainer", gender: "male", color: "", x: 0, z: 0, dir: "down", step: 0, seat: -1, ip, room,
      country: String(req.cf?.country || "").slice(0, 2), visitor: await visitorOf(ip) });
    await this.ensureHeartbeatAlarm();
    // v: the deploy that is running. A tab that reconnects and sees another one reloads itself.
    server.send(JSON.stringify({ t: "you", id, v: this.env.VERSION?.id || "", now: Date.now(), token: leaveToken }));
    const radio = await this.state.storage.get("radio");
    if (radio) server.send(JSON.stringify({ t: "radio", command: radio }));
    // the capybara and the cats live in the town
    const capy = room === HOME && (await this.state.storage.get("capy"));
    if (capy) server.send(JSON.stringify({ t: "capy", ...capy }));
    const cats = room === HOME && (await this.state.storage.get("cats"));
    if (cats && typeof cats === "object") {
      for (const id of CAT_IDS) {
        if (cats[id]) server.send(JSON.stringify({ t: "cat", id, ...cats[id] }));
      }
    }
    const visits = room === HOME && await this.state.storage.get("owl-visits");
    if (visits && typeof visits === "object") {
      for (const id of OWL_IDS) {
        const v = visits[id];
        if (v?.playerId && v.until > Date.now()) server.send(JSON.stringify({ t: "owl", id, playerId: v.playerId, at: v.at, until: v.until }));
      }
    }
    const rides = room === HOME && (await this.state.storage.get("cat-rides"));
    if (rides && typeof rides === "object") {
      const now = Date.now();
      const online = new Set(this.players(HOME).map((q) => q.id));
      for (const id of CAT_IDS) {
        const r = rides[id];
        if (r?.playerId && r.until > now && online.has(r.playerId)) {
          server.send(JSON.stringify({
            t: "cat-ride",
            id,
            playerId: r.playerId,
            at: r.at,
            until: r.until,
            ...(r.at > now && Number.isInteger(r.phrase) && { phrase: r.phrase }),
          }));
        }
      }
    }
    for (const [scope, key] of [["global", GLOBAL], ["local", room]]) {
      const messages = await this.history(key);
      server.send(JSON.stringify({ t: "history", scope, messages }));
    }
    server.send(JSON.stringify({ t: "state", players: this.players(room).filter((p) => p.id !== id) }));
    if (room === HOME) {
      await this.queueTtt(async () => {
        const game = await this.syncTttAndBroadcast(server);
        server.send(JSON.stringify({ t: "ttt", game }));
      });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // only each player's public fields (never the IP)
  public(p) {
    return { id: p.id, name: p.name, gender: p.gender, color: p.color || "", cap: p.cap ?? -1, x: p.x, z: p.z, dir: p.dir, step: p.step, seat: p.seat ?? -1, hold: p.hold | 0, ground: !!p.ground, fish: p.fish || null, admin: !!p.admin, prs: p.prs | 0, n: p.acct ?? -1 };
  }
  // the players of one scene (every scene when `room` is left out)
  players(room) {
    return this.openSockets()
      .map((ws) => ws.deserializeAttachment())
      .filter((p) => p && p.joinedAt && (!room || roomOf(p) === room))
      .map((p) => this.public(p));
  }

  // to one scene's players, or to everyone when `room` is left out (the wall, the radio)
  broadcast(msg, except, room) {
    const s = JSON.stringify(msg);
    const dead = [];
    for (const ws of this.openSockets()) {
      if (ws === except) continue;
      if (room && roomOf(ws.deserializeAttachment()) !== room) continue;
      try { ws.send(s); } catch { dead.push(ws); }
    }
    for (const ws of dead) this.leave(ws, 1000, "send failed");
  }

  // Seat changes, moves and join snapshots share one queue so they see each game update in order.
  queueTtt(work) {
    const next = this.tttQueue.then(work);
    this.tttQueue = next.catch(() => {}); // a failed operation still lets the next one reconcile
    return next;
  }

  async loadAndSyncTtt() {
    const game = (await this.state.storage.get("ttt")) ?? createGame();
    const players = this.players(HOME);
    const x = players.find((p) => p.seat === TTT_SEAT_X)?.id;
    const o = players.find((p) => p.seat === TTT_SEAT_O)?.id;
    return syncSeats(game, x, o);
  }

  async saveTttAndBroadcast(game, except) {
    // Keep the last board revision in storage even when both chairs empty so a stale move can never match a later game.
    await this.state.storage.put("ttt", game);
    this.broadcast({ t: "ttt", game }, except, HOME);
  }

  async syncTttAndBroadcast(except) {
    const { state: game, changed } = await this.loadAndSyncTtt();
    if (changed) await this.saveTttAndBroadcast(game, except);
    return game;
  }

  // rate limit (token bucket): movement, seats and games per connection, the rest shared by everyone on one IP
  allowed(p, type) {
    const [cap, refill] = RATES[type] || RATES.other;
    const key = (type === "pos" || type === "sit" || type === "ttt" ? p.id : p.ip) + "|" + type;
    const now = Date.now() / 1000;
    let k = this.buckets.get(key);
    if (!k) this.buckets.set(key, (k = { tokens: cap, at: now }));
    k.tokens = Math.min(cap, k.tokens + (now - k.at) * refill);
    k.at = now;
    if (k.tokens < 1) return false;
    k.tokens -= 1;
    return true;
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_BYTES || (raw.length > MAX_BYTES / 3 && new TextEncoder().encode(raw).byteLength > MAX_BYTES)) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object") return;
    const p = ws.deserializeAttachment();
    if (!p) return;
    if (!p.joinedAt && m.t !== "hello") return;
    // what a player does is seen by the players of the same scene
    const room = roomOf(p);
    const say = (msg, except) => this.broadcast(msg, except, room);
    if (room !== HOME && TOWN_ONLY.includes(m.t)) return;
    let type = "other";
    if (m.t === "pos" || m.t === "sit" || m.t === "ttt" || m.t === "chat" || m.t === "emote" || m.t === "typing" || m.t === "typing-stop") type = m.t;
    else if (m.t === "dm") type = "chat";
    else if (m.t === "github-start") type = "github";
    else if (SOCIAL.includes(m.t)) type = "social";
    // the seat the room really has for this player, tagged with the request it answers
    const seatReply = (seat = p.seat ?? -1) => ws.send(JSON.stringify({ t: "seat", id: p.id, seat, n: Number.isSafeInteger(m.n) ? m.n : 0 }));
    if (!this.allowed(p, type)) {
      if (type === "chat") this.strike(ws, p.ip);
      // a dropped sit would leave the client and the room disagreeing: tell it where it really is without queuing work
      if (type === "sit") seatReply();
      return;
    }

    if (m.t === "hello") {
      // A tab opened before the self-reload existed doesn't know `v`. The only thing that makes it
      // reload is the answer to an admin login, so it gets that once and comes back as a new tab.
      // (It only clears a password saved in that tab; no admin right is given.)
      if (m.v !== 1) return void ws.send(JSON.stringify({ t: "admin-ok" }));
      if (p.joinedAt) return;
      p.name = this.nameFor(ws, m.name);
      p.gender = gender(m.gender);
      p.color = nameColor(m.color);
      p.cap = cap(m.cap);
      // where the player already is (a reconnect, or a saved spot), so others see them there at once
      p.x = number(m.x);
      p.z = number(m.z);
      p.dir = DIRS.includes(m.dir) ? m.dir : "down";
      p.joinedAt = Date.now();
      if (typeof m.key === "string" && PLAYER_KEY.test(m.key)) p.key = m.key; // never sent to anyone
      ws.serializeAttachment(p);
      // the newest tab wins, in any scene: the same browser's other characters leave
      if (p.key) this.replaceOthers(ws, p.key);
      this.stat("join", p);
      say({ t: "joined", player: this.public(p) }, ws);
      await this.rememberName(p);
    } else if (m.t === "gender") {
      p.gender = gender(m.gender);
      p.cap = cap(m.cap);
      ws.serializeAttachment(p);
      say({ t: "gender", id: p.id, gender: p.gender, cap: p.cap }, ws);
      await this.saveLook(p);
    } else if (m.t === "color") {
      p.color = nameColor(m.color);
      ws.serializeAttachment(p);
      say({ t: "color", id: p.id, color: p.color }, ws);
      await this.saveLook(p);
    } else if (m.t === "name") {
      p.name = this.nameFor(ws, m.name);
      ws.serializeAttachment(p);
      say({ t: "name", id: p.id, name: p.name }, ws);
      await this.rememberName(p);
      await this.saveLook(p);
    } else if (m.t === "pos") {
      p.x = number(m.x);
      p.z = number(m.z);
      p.dir = DIRS.includes(m.dir) ? m.dir : "down";
      p.step = Math.abs(m.step | 0) % 4;
      ws.serializeAttachment(p);
      // run: the sender is running (others draw the run frames); not kept, the next pos says it again
      say({ t: "pos", id: p.id, x: p.x, z: p.z, dir: p.dir, step: p.step, ...(m.run && { run: 1 }) }, ws);
    } else if (m.t === "sit") {
      // one player per seat; -1 stands up. A taken seat is refused back to the sender only,
      // with the seat the room really has for them
      const seat = Number.isInteger(m.seat) && m.seat >= 0 && m.seat < seatsIn(room) ? m.seat : -1;
      await this.queueTtt(async () => {
        const current = ws.deserializeAttachment();
        if (!current || current.left || ws.readyState !== 1) return;
        const prevSeat = current.seat ?? -1;
        if (seat >= 0 && this.players(room).some((q) => q.id !== current.id && q.seat === seat)) {
          seatReply(prevSeat);
          return;
        }
        // nobody gets into the roller coaster's sleigh while it is out on the track
        if (room === HOME && seat >= COASTER_SEATS[0] && seat < COASTER_SEATS[1] && seat !== prevSeat && !coasterBoarding(Date.now())) {
          seatReply(prevSeat);
          return;
        }
        current.seat = seat;
        ws.serializeAttachment(current);
        // not back to the sender: it already moved, and a late echo would undo a quick sit/stand
        say({ t: "seat", id: current.id, seat }, ws);
        if (room === HOME && (isTttSeat(prevSeat) || isTttSeat(seat))) await this.syncTttAndBroadcast();
      });
    } else if (m.t === "ttt") {
      const validAction =
        (m.action === "move" && Number.isInteger(m.cell) && m.cell >= 0 && m.cell < 9) ||
        m.action === "rematch";
      if (!p.joinedAt || !isTttSeat(p.seat) || !validAction || !Number.isSafeInteger(m.rev)) return;
      await this.queueTtt(async () => {
        const { state, changed } = await this.loadAndSyncTtt();
        const current = ws.deserializeAttachment();
        let game = state;
        if (ws.readyState === 1 && current?.joinedAt && !current.left && isTttSeat(current.seat)) {
          if (m.action === "move") game = applyMove(state, current.id, m.cell, m.rev).state;
          else if (m.action === "rematch") game = requestRematch(state, current.id, m.rev).state;
        }
        if (changed || game !== state) await this.saveTttAndBroadcast(game);
      });
    } else if (m.t === "capy") {
      // Someone fed the capybara. The clients walk it by the room's clock; a feeding stops that clock
      // for it from `at` to `until`, and `lost` adds up every stop before, so everyone computes the
      // same spot. One feeding at a time, with a rest after: it can't be kept sitting forever.
      const now = Date.now();
      const c = (await this.state.storage.get("capy")) || { at: 0, until: 0, lost: 0 };
      if (now < c.until + CAPY_REST_MS) return;
      const fed = { at: now, until: now + CAPY_SIT_MS, lost: c.lost + (c.until - c.at) };
      await this.state.storage.put("capy", fed);
      say({ t: "capy", ...fed, phrase: Math.floor(Math.random() * 1000) });
    } else if (m.t === "stone") {
      // only relayed (nothing kept): 1 to 6 touches, each a pair of finite numbers in the town
      if (!Array.isArray(m.pts) || m.pts.length < 1 || m.pts.length > 6) return;
      const pts = m.pts.map((q) => (Array.isArray(q) && q.length === 2 ? q.map(number) : null));
      if (pts.some((q) => !q)) return;
      say({ t: "stone", id: p.id, pts }, ws);
    } else if (m.t === "emote") {
      // only relayed to the scene (nothing kept): one of the emotes, by its number
      const e = emoteIndex(m.e);
      if (e < 0) return;
      say({ t: "emote", id: p.id, e }, ws);
    } else if (m.t === "ground") {
      // kept on the player, so whoever joins later sees them sitting there
      p.ground = m.on === true;
      ws.serializeAttachment(p);
      say({ t: "ground", id: p.id, on: p.ground }, ws);
    } else if (m.t === "fish") {
      // the fishing line is out (where the bobber floats, in the town) or back in. Kept on the
      // player, so whoever joins later sees it; the timer itself stays in that player's browser
      p.fish = m.on === true ? [number(m.x), number(m.z)] : null;
      ws.serializeAttachment(p);
      say({ t: "fish", id: p.id, fish: p.fish }, ws);
    } else if (m.t === "cat") {
      if (typeof m.id !== "string" || !CAT_IDS.includes(m.id)) return;
      const now = Date.now();
      const [cats, rides] = await Promise.all([
        this.state.storage.get("cats").then((v) => v || {}),
        this.state.storage.get("cat-rides").then((v) => v || {}),
      ]);
      const c = cats[m.id] || { at: 0, until: 0, lost: 0 };
      if (now < c.until + CAT_REST_MS) return;
      // a cat actively riding someone's head cannot be fed until it hops back down
      // (a roaming cat with an invisible future staggered auto-ride can still be fed)
      if (rides[m.id]?.playerId && rides[m.id].at <= now && rides[m.id].until > now) return;
      const hadPendingSelf = !!(rides[m.id]?.playerId && rides[m.id].at > now && rides[m.id].until > now);
      const playerBusy = Object.entries(rides).some(
        ([otherId, r]) => otherId !== m.id && r?.playerId === p.id && r.until > now && (r.at <= now || cats[otherId]?.until > now),
      );
      const fed = { at: now, until: now + CAT_SIT_MS, lost: c.lost + (c.until - c.at) };
      cats[m.id] = fed;
      const cancelled = [];
      let ride = null;
      if (!playerBusy && Math.random() < CAT_FEED_RIDE_CHANCE) {
        for (const [otherId, r] of Object.entries(rides)) {
          if (otherId !== m.id && r?.playerId === p.id && r.at > now && r.until > now && !(cats[otherId]?.until > now)) {
            delete rides[otherId];
            cancelled.push({ t: "cat-ride", id: otherId, playerId: null, at: now, until: now });
          }
        }
        const phrase = Math.floor(Math.random() * 1000);
        ride = { playerId: p.id, at: fed.until, until: fed.until + CAT_RIDE_MS, phrase };
        rides[m.id] = ride;
      } else if (hadPendingSelf) {
        delete rides[m.id];
        cancelled.push({ t: "cat-ride", id: m.id, playerId: null, at: now, until: now });
      }
      await this.state.storage.put(ride || cancelled.length ? { cats, "cat-rides": rides } : { cats });
      say({ t: "cat", id: m.id, ...fed, phrase: Math.floor(Math.random() * 1000) });
      for (const msg of cancelled) say(msg);
      if (ride) say({ t: "cat-ride", id: m.id, ...ride });
    } else if (m.t === "hold") {
      // what the player holds; the client draws it on someone seated, and the coffee or cigarette also on someone standing still
      p.hold = [1, 2, 3, 4].includes(m.item) ? m.item : 0;
      ws.serializeAttachment(p);
      say({ t: "hold", id: p.id, item: p.hold }, ws);
    } else if (m.t === "github-start") {
      await this.githubStart(ws);
    } else if (m.t === "github-poll") {
      await this.githubPoll(ws);
    } else if (m.t === "github") {
      await this.githubResume(ws, m.session);
    } else if (m.t === "github-out") {
      if (typeof m.session === "string" && GH_SESSION.test(m.session)) {
        try { await this.accounts.closeSession(await sessionKey(m.session)); } catch {}
      }
      await this.setContributor(ws, null);
    } else if (m.t === "rps") {
      await this.rpsMessage(ws, p, m);
    } else if (m.t === "dm" || SOCIAL.includes(m.t)) {
      await this.socialMessage(ws, p, m);
    } else if (m.t === "auth") {
      if (!(await this.isAdmin(ws, p, m.password))) return;
      // everyone sees who the admin is (badge over the name, colour in the chat)
      const current = ws.deserializeAttachment();
      if (!current || current.left || ws.readyState !== 1) return;
      current.admin = true;
      ws.serializeAttachment(current);
      say({ t: "admin", id: current.id });
      if (!m.quiet) ws.send(JSON.stringify({ t: "admin-ok" }));
    } else if (m.t === "who") {
      if (!(await this.isAdmin(ws, p, m.password))) return;
      const all = this.openSockets().map((w) => w.deserializeAttachment()).filter(Boolean);
      const target = all.find((q) => q.id === cleanText(m.id, 16));
      if (!target) return;
      const tag = await this.tagOf(target.ip);
      const names = (await this.namesOf(tag)).map((n) => n.name).filter((n) => n !== target.name);
      const sameTag = all.filter((q) => q.ip === target.ip && q.id !== target.id).map((q) => q.name);
      ws.send(JSON.stringify({ t: "who", id: target.id, tag, names, sameTag }));
    } else if (m.t === "mod") {
      if (!(await this.isAdmin(ws, p, m.password))) return;
      await this.moderate(ws, m.action, cleanText(m.id, 16));
    } else if (m.t === "radio") {
      if (!(await this.isAdmin(ws, p, m.password))) return;
      const command = { idx: Math.max(0, Math.min(999, m.idx | 0)), at: Date.now() };
      await this.state.storage.put("radio", command);
      this.broadcast({ t: "radio", command });
    } else if (m.t === "typing") {
      const draft = typeof m.text === "string" ? m.text.trim() : "";
      if (!draft || draft.startsWith("/")) return;
      const spam = this.spamOf(p.ip, Date.now());
      if (spam.mutedUntil > Date.now()) return;
      p.typingAt = Date.now();
      ws.serializeAttachment(p);
      say({ t: "typing", id: p.id }, ws);
    } else if (m.t === "typing-stop") {
      if (!p.typingAt) return;
      delete p.typingAt;
      ws.serializeAttachment(p);
      say({ t: "typing-stop", id: p.id }, ws);
    } else if (m.t === "chat") {
      if (p.typingAt) {
        delete p.typingAt;
        ws.serializeAttachment(p);
        say({ t: "typing-stop", id: p.id }, ws);
      }
      const text = cleanChat(cleanText(m.text, 140), 140);
      if (text === null) return void ws.send(JSON.stringify({ t: "error", msg: "message blocked" }));
      if (!text) return;
      const now = Date.now();
      const s = this.spamOf(p.ip, now);
      if (s.mutedUntil > now) return this.tellMuted(ws, s.mutedUntil);
      s.repeats = text === s.lastText && now - s.lastAt < REPEAT_WINDOW_MS ? s.repeats + 1 : 1;
      if (s.repeats > REPEAT_LIMIT) return this.strike(ws, p.ip);
      s.lastText = text;
      s.lastAt = now;
      // the global chat reaches every scene (the main one: there are few people, and they shouldn't be
      // split by where they stand); the local one, this scene only
      const local = m.scope === "local";
      const msg = { id: p.id, name: p.name, text, at: now, ...(p.color && { color: p.color }), ...(p.admin && { admin: true }), ...(p.prs > 0 && { prs: p.prs }), ...(p.acct != null && { n: p.acct }) };
      const scope = local ? "local" : "global";
      this.broadcast({ t: "chat", scope, ...msg }, null, local ? room : undefined);
      this.stat("chat", p);
      const key = local ? room : GLOBAL;
      await this.saveHistory([...(await this.history(key)), msg], key);
    }
  }

  // ---- contributors (GitHub login) ----
  // Step 1 of the device flow: GitHub gives a short code the player types at github.com/login/device.
  async githubStart(ws) {
    const fail = (msg) => ws.send(JSON.stringify({ t: "github-fail", msg }));
    const id = ws.deserializeAttachment()?.id;
    if (!this.env.GITHUB_CLIENT_ID || !this.accounts.on) return fail("github login is not set up on this server");
    if (!id || this.ghBusy.has(id)) return;
    this.ghBusy.add(id);
    let r = null;
    try {
      const res = await fetch(GH_WEB + "/login/device/code", {
        method: "POST",
        headers: { ...GH_HEADERS, "Content-Type": "application/json" },
        // user:email: the account keeps the player's verified e-mail (worker/accounts.js); nothing else is asked for
        body: JSON.stringify({ client_id: this.env.GITHUB_CLIENT_ID, scope: "user:email" }),
      });
      r = await res.json();
    } catch {} finally { this.ghBusy.delete(id); }
    if (typeof r?.device_code !== "string" || r.device_code.length > 100 || typeof r.user_code !== "string") return fail("github did not answer, try again");
    // the calls above took a while: read the player again, not a copy from before
    const p = ws.deserializeAttachment();
    if (!p || p.left) return;
    const every = Math.min(30, Math.max(5, r.interval | 0));
    p.ghDevice = r.device_code;
    p.ghUntil = Date.now() + Math.min(900, Math.max(60, r.expires_in | 0)) * 1000;
    ws.serializeAttachment(p);
    ws.send(JSON.stringify({ t: "github-code", code: cleanText(r.user_code, 12), url: GH_WEB + "/login/device", every, until: p.ghUntil }));
  }
  // Step 2: ask GitHub if the code was typed. Then the token says who the player is, reads the pull
  // requests once and is thrown away; the browser keeps a session of the room's own.
  async githubPoll(ws) {
    const first = ws.deserializeAttachment();
    if (!first?.ghDevice || this.ghBusy.has(first.id)) return;
    const end = (msg) => {
      const p = ws.deserializeAttachment();
      if (p) {
        delete p.ghDevice;
        delete p.ghUntil;
        ws.serializeAttachment(p);
      }
      if (msg) ws.send(JSON.stringify({ t: "github-fail", msg }));
    };
    if (Date.now() > first.ghUntil) return end("the code expired, type /github again");
    this.ghBusy.add(first.id);
    try {
      const r = await (await fetch(GH_WEB + "/login/oauth/access_token", {
        method: "POST",
        headers: { ...GH_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: this.env.GITHUB_CLIENT_ID, device_code: first.ghDevice, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
      })).json();
      if (r?.error === "authorization_pending" || r?.error === "slow_down") return;
      if (typeof r?.access_token !== "string") return end(r?.error === "access_denied" ? "github login cancelled" : "github login failed, type /github again");
      const auth = { ...GH_HEADERS, Authorization: "Bearer " + r.access_token };
      const user = await (await fetch(GH_API + "/user", { headers: auth })).json();
      const login = typeof user?.login === "string" ? user.login.toLowerCase() : "";
      if (!GH_LOGIN.test(login)) return end("github login failed, type /github again");
      const githubId = Number.isSafeInteger(user.id) && user.id > 0 ? user.id : null;
      let email = null;
      try { email = primaryEmail(await (await fetch(GH_API + "/user/emails?per_page=100", { headers: auth })).json()); } catch {}
      await this.readContributors(auth);
      // the account (made now, on a first login) and a session of the room's own for this browser
      let account;
      const session = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
      try {
        account = await this.accounts.signIn({ login, githubId, email });
        await this.accounts.openSession(await sessionKey(session), account.n);
      } catch {
        return end("could not open your account, type /github again");
      }
      end();
      const prs = await this.setContributor(ws, account);
      ws.send(JSON.stringify({ t: "github-ok", session, login, prs }));
    } catch {
      // GitHub is slow or down: the player keeps asking until the code expires
    } finally {
      this.ghBusy.delete(first.id);
    }
  }
  // A browser that logged in before comes back with its session.
  async githubResume(ws, session) {
    if (typeof session !== "string" || !GH_SESSION.test(session) || !this.accounts.on) return;
    let account;
    try {
      account = await this.accounts.session(await sessionKey(session));
    } catch {
      return; // the accounts database did not answer: a guest for now, the browser keeps its session
    }
    if (!account) return void ws.send(JSON.stringify({ t: "github-out" }));
    await this.setContributor(ws, account);
  }
  // Whose connection this is: its account (worker/accounts.js; null = nobody) and how many merged pull
  // requests its GitHub login has; everyone is told.
  async setContributor(ws, account) {
    const login = account?.login || "";
    const counts = login ? await this.contributors() : {};
    const p = ws.deserializeAttachment();
    if (!p || p.left) return 0;
    const before = p.prs | 0;
    const was = p.acct ?? -1;
    p.gh = login;
    p.prs = Math.min(9999, counts[login] | 0);
    if (account) p.acct = account.n;
    else delete p.acct;
    ws.serializeAttachment(p);
    if (p.prs !== before) this.broadcast({ t: "contrib", id: p.id, prs: p.prs }, null, roomOf(p));
    const now = p.acct ?? -1;
    if (now !== was) {
      this.broadcast({ t: "acct", id: p.id, n: now }, null, roomOf(p));
      if (was >= 0) await this.presence(was, false);
    }
    if (account) await this.accountAttached(ws, account, now !== was);
    else if (was >= 0) ws.send(JSON.stringify({ t: "account", n: -1 }));
    return p.prs;
  }
  // { login: merged pull requests }, from storage; read again from GitHub in the background when it gets old
  // or after a deploy
  async contributors() {
    const saved = (await this.state.storage.get("contributors")) || { counts: {}, at: 0 };
    // old, or counted by another deploy: a deploy often follows a merge, so the first read after one is fresh
    const stale = Date.now() - saved.at > GH_COUNTS_FRESH_MS || (saved.v || "") !== (this.env.VERSION?.id || "");
    if (stale && Date.now() - this.ghTriedAt > GH_RETRY_MS) this.state.waitUntil(this.readContributors().catch(() => {}));
    return saved.counts;
  }
  // Counts the merged pull requests of GITHUB_REPO per author. With a player's token on a login, without one
  // otherwise (public data; GitHub allows few such calls an hour, hence the cache). A failed read keeps the old counts.
  async readContributors(headers = GH_HEADERS) {
    const repo = this.env.GITHUB_REPO || "";
    if (!GH_REPO.test(repo)) return;
    this.ghTriedAt = Date.now();
    const counts = {};
    for (let page = 1; page <= GH_PAGES; page++) {
      const res = await fetch(`${GH_API}/repos/${repo}/pulls?state=closed&per_page=100&page=${page}`, { headers });
      if (!res.ok) return;
      const list = await res.json();
      if (!Array.isArray(list)) return;
      for (const pr of list) {
        const login = typeof pr?.user?.login === "string" ? pr.user.login.toLowerCase() : "";
        if (pr?.merged_at && GH_LOGIN.test(login)) counts[login] = (counts[login] || 0) + 1;
      }
      if (list.length < 100) break;
    }
    await this.state.storage.put("contributors", { counts, at: Date.now(), v: this.env.VERSION?.id || "" });
    // players already in the room get their new count
    for (const ws of this.openSockets()) {
      const p = ws.deserializeAttachment();
      if (!p?.gh || p.left || (p.prs | 0) === (counts[p.gh] | 0)) continue;
      p.prs = Math.min(9999, counts[p.gh] | 0);
      ws.serializeAttachment(p);
      this.broadcast({ t: "contrib", id: p.id, prs: p.prs }, null, roomOf(p));
    }
  }

  // a refused name becomes a random trainer name, and the player is told so it shows the same
  nameFor(ws, raw) {
    const name = cleanText(raw, 16) || "trainer";
    // nobody can pose as staff by name: the real admin is shown by the badge
    const staff = /admin|moderador|moderator|staff/.test(normalize(name));
    if (!badName(name) && !staff) return name;
    const fallback = "trainer" + Math.floor(Math.random() * 900 + 100);
    try { ws.send(JSON.stringify({ t: "rename", name: fallback, msg: "that name is not allowed" })); } catch {}
    return fallback;
  }

  // failures counted per IP in storage, so reconnecting doesn't reset them
  async isAdmin(ws, p, password) {
    const check = await this.checkAdmin(p.ip, password);
    if (!check.ok) ws.send(JSON.stringify({ t: "error", msg: check.msg }));
    return check.ok;
  }
  async checkAdmin(ip, password) {
    // bump the "v3" prefix to drop every stored lock
    const lockKey = "admin-fail-v3:" + ip;
    const lock = (await this.state.storage.get(lockKey)) || { fails: 0, until: 0 };
    if (lock.until > Date.now()) return { ok: false, msg: "admin locked, try later" };
    if (!this.env.ADMIN_PASSWORD || typeof password !== "string" || !equal(password, this.env.ADMIN_PASSWORD)) {
      lock.fails = lock.until ? 1 : lock.fails + 1; // a finished lock starts over
      lock.until = lock.fails >= ADMIN_ATTEMPTS ? Date.now() + ADMIN_LOCK_MS : 0;
      if (lock.until) lock.fails = 0;
      await this.state.storage.put(lockKey, lock);
      return { ok: false, msg: "invalid admin password" };
    }
    await this.state.storage.delete(lockKey);
    return { ok: true };
  }

  // kick / ban a player by id: everyone on that player's IP loses the room
  async moderate(adminWs, action, id) {
    const tell = (msg) => adminWs.send(JSON.stringify({ t: "notice", msg }));
    if (action === "unban") {
      const bans = await this.state.storage.list({ prefix: "ban:" });
      await this.state.storage.delete([...bans.keys()]);
      return tell(`unbanned ${bans.size}`);
    }
    if (action !== "kick" && action !== "ban") return;
    const sockets = this.openSockets();
    const target = sockets.map((w) => w.deserializeAttachment()).find((p) => p?.id === id);
    if (!target || adminWs.deserializeAttachment()?.id === id) return tell("that player already left");
    const name = target.name;
    const ips = new Set([target.ip]);
    // a banned player's messages leave the history too
    const gone = new Set(sockets.map((w) => w.deserializeAttachment()).filter((q) => q && ips.has(q.ip)).map((q) => q.id));
    for (const room of [...ROOMS, GLOBAL]) await this.saveHistory((await this.history(room)).filter((m) => !gone.has(m.id)), room);
    const until = Date.now() + (action === "ban" ? BAN_MS : KICK_MS);
    for (const ip of ips) await this.state.storage.put("ban:" + ip, until);
    const msg = action === "ban" ? "you were banned from the room" : "you were kicked, come back later";
    for (const w of sockets) {
      if (w === adminWs || !ips.has(w.deserializeAttachment()?.ip)) continue;
      try { w.send(JSON.stringify({ t: "kicked", msg })); } catch {}
      this.leave(w, 4003, action);
    }
    await this.syncHeartbeatAlarm();
    await this.tttQueue;
    tell(`${action === "ban" ? "banned" : "kicked"} ${name}`);
  }

  // short, stable tag for an IP: HMAC with a random key kept in this room's storage, so it can't
  // be turned back into the IP or recomputed by anyone else
  async tagOf(ip) {
    if (!this.tagKey) {
      let raw = await this.state.storage.get("tag-key");
      if (!raw) await this.state.storage.put("tag-key", (raw = [...crypto.getRandomValues(new Uint8Array(32))]));
      this.tagKey = await crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    }
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", this.tagKey, new TextEncoder().encode(ip)));
    return [...sig.slice(0, 2)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async namesOf(tag) {
    const all = (await this.state.storage.get("names:" + tag)) || [];
    return all.filter((n) => n.at > Date.now() - NAMES_MS);
  }
  async rememberName(p) {
    const tag = await this.tagOf(p.ip);
    const names = (await this.namesOf(tag)).filter((n) => n.name !== p.name);
    await this.state.storage.put("names:" + tag, [...names, { name: p.name, at: Date.now() }].slice(-NAMES_KEEP));
  }

  // kept in storage so it survives the object sleeping (hibernation)
  // each scene has its own local chat history, and the game one global history (see historyKey)
  async history(room = HOME) {
    const all = (await this.state.storage.get(historyKey(room))) || [];
    return all.filter((m) => m.at > Date.now() - HISTORY_MS);
  }
  async saveHistory(messages, room = HOME) {
    await this.state.storage.put(historyKey(room), messages.slice(-HISTORY_SIZE));
  }

  spamOf(ip, now) {
    let s = this.spam.get(ip);
    if (!s) this.spam.set(ip, (s = { strikes: 0, mutedUntil: 0, lastStrike: 0, lastText: "", lastAt: 0, repeats: 0 }));
    if (s.strikes && now - s.lastStrike > STRIKE_RESET_MS) s.strikes = 0;
    return s;
  }
  // a spam strike: mute this IP, longer each time
  strike(ws, ip) {
    const now = Date.now();
    const s = this.spamOf(ip, now);
    if (s.mutedUntil > now) return; // already muted; don't stack while muted
    const ms = MUTE_STEPS_MS[Math.min(s.strikes, MUTE_STEPS_MS.length - 1)];
    s.strikes++;
    s.lastStrike = now;
    s.mutedUntil = now + ms;
    if (!ms) {
      try { ws.send(JSON.stringify({ t: "error", msg: "slow down, next time you get muted" })); } catch {}
      return;
    }
    this.tellMuted(ws, s.mutedUntil);
  }
  tellMuted(ws, until) {
    const secs = Math.ceil((until - Date.now()) / 1000);
    const wait = secs >= 60 ? Math.ceil(secs / 60) + " min" : secs + " s";
    try { ws.send(JSON.stringify({ t: "error", msg: `muted for spam, ${wait} left` })); } catch {}
  }

  async ensureHeartbeatAlarm() {
    if ((await this.state.storage.getAlarm()) == null) {
      await this.state.storage.setAlarm(Date.now() + HEARTBEAT_CHECK_MS);
    }
  }
  async syncHeartbeatAlarm() {
    if (this.openSockets().length === 0) await this.state.storage.deleteAlarm();
  }
  async alarm() {
    const now = Date.now();
    const stale = [];
    for (const ws of this.state.getWebSockets()) {
      const p = ws.deserializeAttachment();
      if (ws.readyState !== 1 || !p || p.left) {
        stale.push(ws);
        continue;
      }
      if (!p.joinedAt) {
        if (now - (p.connectedAt ?? now) > HELLO_TIMEOUT_MS) stale.push(ws);
        continue;
      }
      const lastSeen = this.state.getWebSocketAutoResponseTimestamp?.(ws)?.getTime() ?? p.connectedAt ?? p.joinedAt ?? now;
      if (now - lastSeen > HEARTBEAT_TIMEOUT_MS) stale.push(ws);
    }
    for (const ws of stale) this.leave(ws, 1000, "heartbeat timeout");
    await this.maybeStartCatRide(Date.now());
    await this.maybeStartOwlVisit(Date.now());
    await this.rpsSweep(Date.now()).catch(() => {}); // never in the way of the next alarm
    if (this.openSockets().length > 0) await this.state.storage.setAlarm(Date.now() + HEARTBEAT_CHECK_MS);
    await this.tttQueue;
  }
  // Server-only cat-on-head lottery: picks random online players on the heartbeat alarm,
  // shuffling cat order, staggering jumps across CAT_RIDE_STAGGER_MS, and avoiding players
  // already carrying (or scheduled to carry) a cat.
  async maybeStartCatRide(now) {
    const players = this.players(HOME); // the cats only climb on someone who is in the town
    if (!players.length) return;
    const [rides, cats] = await Promise.all([
      this.state.storage.get("cat-rides").then((v) => v || {}),
      this.state.storage.get("cats").then((v) => v || {}),
    ]);
    const occupied = await this.headsTaken(now, rides);
    const available = players.filter((p) => !occupied.has(p.id));
    if (!available.length) return;
    const order = [...CAT_IDS];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const winners = [];
    for (const id of order) {
      if (!available.length) break;
      const r = rides[id];
      if (r && now < r.until + CAT_RIDE_EVERY_MS) continue;
      if (cats[id]?.until > now) continue;
      if (Math.random() >= CAT_RIDE_CHANCE) continue;
      const [pick] = available.splice(Math.floor(Math.random() * available.length), 1);
      winners.push({ id, pick });
    }
    if (!winners.length) return;
    const slice = CAT_RIDE_STAGGER_MS / winners.length;
    const margin = Math.min(2_000, slice * 0.15);
    const started = [];
    for (let i = 0; i < winners.length; i++) {
      const { id, pick } = winners[i];
      const offset = Math.floor(i * slice + Math.random() * Math.max(1, slice - margin));
      const at = now + offset;
      const phrase = Math.floor(Math.random() * 1000);
      const ride = { playerId: pick.id, at, until: at + CAT_RIDE_MS, phrase };
      rides[id] = ride;
      started.push({ t: "cat-ride", id, ...ride });
    }
    await this.state.storage.put("cat-rides", rides);
    for (const msg of started) this.broadcast(msg, null, HOME);
  }
  // players with a cat or an owl on their head: one animal per head
  async headsTaken(now, rides, visits) {
    rides ??= (await this.state.storage.get("cat-rides")) || {};
    visits ??= (await this.state.storage.get("owl-visits")) || {};
    return new Set(
      [...Object.values(rides), ...Object.values(visits)]
        .filter((r) => r?.playerId && r.until > now)
        .map((r) => r.playerId),
    );
  }
  // the owls' turn of the same lottery: at most one owl lands on a head per tick
  async maybeStartOwlVisit(now) {
    const players = this.players(HOME); // the owls are the town's too
    if (!players.length) return;
    const visits = (await this.state.storage.get("owl-visits")) || {};
    const occupied = await this.headsTaken(now, undefined, visits);
    const available = players.filter((p) => !occupied.has(p.id));
    if (!available.length) return;
    for (const id of OWL_IDS) {
      const v = visits[id];
      if (v && now < v.until + OWL_VISIT_EVERY_MS) continue;
      if (Math.random() > CAT_RIDE_CHANCE) continue;
      const pick = available[Math.floor(Math.random() * available.length)];
      visits[id] = { playerId: pick.id, at: now, until: now + OWL_VISIT_MS };
      this.broadcast({ t: "owl", id, ...visits[id] }, null, HOME);
      await this.state.storage.put("owl-visits", visits);
      return;
    }
  }
  async clearOwlVisitFor(playerId) {
    const visits = await this.state.storage.get("owl-visits");
    if (!visits || typeof visits !== "object") return;
    const now = Date.now();
    let changed = false;
    for (const id of OWL_IDS) {
      const v = visits[id];
      if (v?.playerId === playerId && v.until > now) {
        visits[id] = { playerId: null, at: v.at, until: now };
        changed = true;
        this.broadcast({ t: "owl", id, playerId: null, at: now, until: now }, null, HOME);
      }
    }
    if (changed) await this.state.storage.put("owl-visits", visits);
  }
  async clearCatRideFor(playerId) {
    const rides = await this.state.storage.get("cat-rides");
    if (!rides || typeof rides !== "object") return;
    const now = Date.now();
    let changed = false;
    for (const id of CAT_IDS) {
      const r = rides[id];
      if (r?.playerId === playerId && r.until > now) {
        if (r.at > now) delete rides[id];
        else rides[id] = { playerId: null, at: r.at, until: now };
        changed = true;
        this.broadcast({ t: "cat-ride", id, playerId: null, at: now, until: now }, null, HOME);
      }
    }
    if (changed) await this.state.storage.put("cat-rides", rides);
  }
  async leaveByBeacon(req) {
    const bytes = req.headers.get("Content-Length");
    if (bytes && !(Number(bytes) <= LEAVE_BYTES)) return new Response("too large", { status: 413 });
    const raw = await req.text();
    if (raw.length > LEAVE_BYTES) return new Response("too large", { status: 413 });
    let m;
    try { m = JSON.parse(raw); } catch { return new Response("bad request", { status: 400 }); }
    const id = typeof m?.id === "string" && m.id.length > 0 && m.id.length <= 16 ? m.id : "";
    const token = typeof m?.token === "string" && m.token.length > 0 && m.token.length <= 64 ? m.token : "";
    if (!id || !token) return new Response("bad request", { status: 400 });
    for (const ws of this.state.getWebSockets()) {
      const p = ws.deserializeAttachment();
      if (p?.id === id && p.leaveToken && equal(token, p.leaveToken)) {
        this.leave(ws, 1000, "pagehide");
        await this.syncHeartbeatAlarm();
        break;
      }
    }
    await this.tttQueue;
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }

  async webSocketClose(ws, code, reason) {
    this.leave(ws, code, reason);
    await this.syncHeartbeatAlarm();
    await this.tttQueue;
  }
  async webSocketError(ws) {
    this.leave(ws, 1000, "error");
    await this.syncHeartbeatAlarm();
    await this.tttQueue;
  }
  replaceOthers(ws, key) {
    for (const other of this.openSockets()) {
      if (other === ws || other.deserializeAttachment()?.key !== key) continue;
      try { other.send(JSON.stringify({ t: "replaced" })); } catch {}
      this.leave(other, 4004, "replaced");
    }
  }

  leave(ws, code = 1000, reason = "") {
    if (this.leftSockets.has(ws)) {
      safeClose(ws, code, reason);
      return;
    }
    this.leftSockets.add(ws);
    const p = ws.deserializeAttachment();
    if (p && !p.left) {
      const wasTttSeat = isTttSeat(p.seat);
      p.seat = -1;
      p.left = true;
      try { ws.serializeAttachment(p); } catch {}
      if (p.joinedAt) this.stat("leave", p, [Math.round((Date.now() - p.joinedAt) / 1000)]);
      for (const k of this.buckets.keys()) if (k.startsWith(p.id + "|")) this.buckets.delete(k);
      safeClose(ws, code, reason);
      if (p.joinedAt) {
        this.broadcast({ t: "left", id: p.id }, ws, roomOf(p));
        this.clearCatRideFor(p.id).catch(() => {});
        this.clearOwlVisitFor(p.id).catch(() => {});
        this.rpsLeave(p.id).catch(() => {});
        if (p.acct != null) this.presence(p.acct, false).catch(() => {});
      }
      if (wasTttSeat) {
        const work = this.queueTtt(() => this.syncTttAndBroadcast());
        this.state.waitUntil?.(work);
      }
    } else {
      safeClose(ws, code, reason);
    }
  }
}

installSocial(Room, { cleanText });
installRps(Room, { roomOf });

export default {
  // once a day: archive yesterday's numbers in the room's storage (see Room.archive)
  async scheduled(event, env) {
    await env.ROOM.get(env.ROOM.idFromName(HOME)).fetch("https://room/internal/archive");
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    // stats: the room's Durable Object checks the admin password (same lockout as the game)
    if (url.pathname === "/api/stats") {
      if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
      return env.ROOM.get(env.ROOM.idFromName(HOME)).fetch(req);
    }
    // pagehide beacon: immediate cleanup when closing the tab or browser
    if (url.pathname === "/api/leave") {
      if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
      const origin = req.headers.get("Origin");
      const ok = [url.origin, ...(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean)];
      if (!origin || !ok.includes(origin)) return new Response("origin not allowed", { status: 403 });
      return env.ROOM.get(env.ROOM.idFromName(HOME)).fetch(req);
    }
    // message wall: writes only from the site itself (same origin check as the WebSocket)
    if (url.pathname === "/api/notes" || url.pathname.startsWith("/api/notes/")) {
      if (req.method !== "GET") {
        const origin = req.headers.get("Origin");
        const ok = [url.origin, ...(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean)];
        if (!origin || !ok.includes(origin)) return new Response("origin not allowed", { status: 403 });
      }
      return env.ROOM.get(env.ROOM.idFromName(HOME)).fetch(req);
    }
    // /ws/<scene>  ->  the room's Durable Object. Everything else is the static site (assets).
    const room = roomOfPath(url.pathname);
    if (room === "") return env.ASSETS ? env.ASSETS.fetch(req) : new Response("lofi-lobby", { status: 404 });
    if (room === null) return new Response("unknown room", { status: 404 });

    // only accept connections from the site itself (or origins listed in ALLOWED_ORIGINS)
    const origin = req.headers.get("Origin");
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    allowed.push(url.origin);
    if (!origin || !allowed.includes(origin)) return new Response("origin not allowed", { status: 403 });

    // one object for every scene: it is told which scene this connection is in
    const fwd = new Request(req);
    fwd.headers.set("X-Room", room);
    return env.ROOM.get(env.ROOM.idFromName(HOME)).fetch(fwd);
  },
};
