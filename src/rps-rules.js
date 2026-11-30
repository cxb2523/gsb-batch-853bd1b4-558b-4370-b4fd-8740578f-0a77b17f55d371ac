// Rock, paper, scissors between two players: the rules and the state of every invite and match.
// The room (worker/rps.js) keeps the state and checks who is who and where; this file only decides.
// Each step takes the state and the time, and returns { ok, state, out, error }: the new state, and
// the messages to send, as [playerId, message]. A match is private: messages only go to its two
// players. No three.js and no Workers here: the worker, the browser and the tests import it.

export const PICKS = ["rock", "paper", "scissors"];
export const RPS_NEAR = 10; // world units: how close you must be to challenge or accept
export const RPS_FAR = 16; // a match ends if the two walk further apart than this
export const INVITE_MS = 30_000; // an invite waits this long for an answer
export const ROUND_MS = 15_000; // each round's time to pick
export const OFFER_MS = 15_000; // after a one-round match: time for the loser to ask for a best of 3, and then for the winner to answer
export const INVITE_COOLDOWN_MS = 3_000; // between two invites from the same player
export const DECLINE_COOLDOWN_MS = 60_000; // after a no, the same player can't challenge them again for this long
export const MAX_INCOMING = 5; // invites waiting for one player

export const emptyState = () => ({ invites: [], matches: [], lastInvite: {}, declined: {} });

// "rock" beats "scissors", "scissors" beats "paper", "paper" beats "rock"
const BEATS = { rock: "scissors", scissors: "paper", paper: "rock" };
// 1: a wins, -1: b wins, 0: a tie
export function outcome(a, b) {
  if (!PICKS.includes(a) || !PICKS.includes(b)) throw new Error("not a pick");
  return a === b ? 0 : BEATS[a] === b ? 1 : -1;
}

const winsNeeded = (best) => (best === 3 ? 2 : 1);
const other = (match, id) => (match.a === id ? match.b : match.a);
export const matchOf = (state, id) => state.matches.find((x) => x.a === id || x.b === id) || null;
const fail = (state, error) => ({ ok: false, state, out: [], error });
const done = (state, out = []) => ({ ok: true, state, out });
// a copy of the state, so a refused step leaves the original as it was
const copy = (s) => Object.assign(emptyState(), structuredClone(s || {}));
// who said no to whom: "from>to"
const pair = (from, to) => `${from}>${to}`;
// the same answer whether they are playing, just said no to someone else, or anything else: nobody
// learns from it who is in a match
const UNAVAILABLE = "they can't play right now";
// what both players are told about the match (the picks only once both are in)
const view = (m) => ({ a: m.a, b: m.b, best: m.best, round: m.round, wins: { ...m.wins }, until: m.until });

/** `from` challenges `to`. `who` is what `to` is shown about `from`: { name, color }. */
export function invite(state, from, to, now, who = {}) {
  const s = copy(state);
  if (from === to) return fail(state, "you can't challenge yourself");
  if (matchOf(s, from)) return fail(state, "finish your match first");
  if (matchOf(s, to)) return fail(state, UNAVAILABLE);
  if (now - (s.lastInvite[from] ?? -Infinity) < INVITE_COOLDOWN_MS) return fail(state, "wait a moment before challenging again");
  if ((s.declined[pair(from, to)] ?? 0) > now) return fail(state, "they said no: give them a minute");
  // one outgoing invite at a time: a new one replaces the old (whose card goes away)
  const out = [];
  for (const i of s.invites.filter((i) => i.from === from)) out.push([i.to, { t: "rps", kind: "gone", from }]);
  s.invites = s.invites.filter((i) => i.from !== from);
  // they already challenged you: accepting is what you meant
  if (s.invites.some((i) => i.from === to && i.to === from && i.until > now)) return accept(s, from, to, now, out);
  if (s.invites.filter((i) => i.to === to && i.until > now).length >= MAX_INCOMING) return fail(state, UNAVAILABLE);
  s.invites.push({ from, to, until: now + INVITE_MS });
  s.lastInvite[from] = now;
  out.push([to, { t: "rps", kind: "invite", from, name: String(who.name || ""), color: String(who.color || ""), until: now + INVITE_MS }]);
  out.push([from, { t: "rps", kind: "sent", to, until: now + INVITE_MS }]);
  return done(s, out);
}

/** `to` says yes to `from`'s invite: the match starts, one round. */
export function accept(state, to, from, now, out = []) {
  const s = copy(state);
  const inv = s.invites.find((i) => i.from === from && i.to === to);
  if (!inv || inv.until <= now) return fail(state, "that challenge is gone");
  if (matchOf(s, from) || matchOf(s, to)) return fail(state, "one of you is in a match");
  // neither player is invited or inviting any more: every card goes, and whoever was waiting on
  // one of them is told they can't play now
  for (const i of s.invites) {
    if (i === inv) continue;
    if (i.from === to || i.from === from) out.push([i.to, { t: "rps", kind: "gone", from: i.from }]);
    if (i.to === to || i.to === from) out.push([i.from, { t: "rps", kind: "end", vs: i.to, reason: "busy" }], [i.to, { t: "rps", kind: "gone", from: i.from }]);
  }
  s.invites = s.invites.filter((i) => ![i.from, i.to].some((id) => id === to || id === from));
  const m = { a: from, b: to, best: 1, round: 1, wins: { [from]: 0, [to]: 0 }, picks: {}, until: now + ROUND_MS, over: false };
  s.matches.push(m);
  for (const id of [m.a, m.b]) out.push([id, { t: "rps", kind: "start", vs: other(m, id), ...view(m) }]);
  return done(s, out);
}

/** `to` says no to `from`'s invite; `from` can't challenge them again for a minute. */
export function decline(state, to, from, now) {
  const s = copy(state);
  const before = s.invites.length;
  s.invites = s.invites.filter((i) => !(i.from === from && i.to === to));
  if (s.invites.length === before) return fail(state, "that challenge is gone");
  s.declined[pair(from, to)] = now + DECLINE_COOLDOWN_MS;
  return done(s, [[from, { t: "rps", kind: "end", vs: to, reason: "declined" }], [to, { t: "rps", kind: "gone", from }]]);
}

/**
 * The ✕ on your panel: in a match, you leave it (quit); otherwise only the challenge you sent is
 * taken back. Invites waiting for you stay, and so does the wait before you can challenge again.
 */
export function cancel(state, id) {
  if (matchOf(state, id)) return quit(state, id, "left");
  const s = copy(state);
  const out = s.invites.filter((i) => i.from === id).map((i) => [i.to, { t: "rps", kind: "gone", from: id }]);
  s.invites = s.invites.filter((i) => i.from !== id);
  return done(s, out);
}

/** A player picks rock, paper or scissors for this round. */
export function throwPick(state, id, pick, now) {
  let s = copy(state);
  if (!PICKS.includes(pick)) return fail(state, "pick rock, paper or scissors");
  // a round whose time ran out ends first
  const expired = expire(s, now);
  s = expired.state;
  const out = expired.out;
  const m = matchOf(s, id);
  if (!m || m.over) return expired.out.length ? done(s, out) : fail(state, "no round to play");
  if (m.picks[id]) return fail(state, "you already picked");
  m.picks[id] = pick;
  const vs = other(m, id);
  if (!m.picks[vs]) {
    out.push([vs, { t: "rps", kind: "ready", id }]); // they picked; what, nobody is told yet
    out.push([id, { t: "rps", kind: "picked", pick }]);
    return done(s, out);
  }
  // both picked: the round's result, the same for both
  const r = outcome(m.picks[m.a], m.picks[m.b]);
  const winner = r === 0 ? null : r > 0 ? m.a : m.b;
  const picks = { ...m.picks };
  if (winner) m.wins[winner]++;
  const finished = winner && m.wins[winner] >= winsNeeded(m.best);
  m.picks = {};
  if (finished) {
    m.over = true;
    m.winner = winner;
    // a one-round match: the loser may ask for a best of 3, for a little while
    if (m.best === 1) m.until = now + OFFER_MS;
    else s.matches = s.matches.filter((x) => x !== m);
  } else {
    m.round++;
    m.until = now + ROUND_MS;
  }
  for (const p of [m.a, m.b]) {
    const canOffer = finished && m.best === 1 && p !== winner;
    out.push([p, { t: "rps", kind: "result", vs: other(m, p), picks, winner, over: !!finished, canOffer, ...view(m) }]);
  }
  return done(s, out);
}

/** After losing a one-round match: ask for a best of 3. */
export function offerBestOf3(state, id, now) {
  const s = copy(state);
  const m = matchOf(s, id);
  if (!m || !m.over || m.best !== 1 || m.winner === id || m.until <= now) return fail(state, "too late for a best of 3");
  if (m.offered) return fail(state, "already asked");
  m.offered = true;
  m.until = now + OFFER_MS; // the winner gets the whole time to answer
  return done(s, [[m.winner, { t: "rps", kind: "offer", from: id, until: m.until }], [id, { t: "rps", kind: "offered", until: m.until }]]);
}

/** The winner says yes to a best of 3: the round played counts as the first. */
export function acceptBestOf3(state, id, now) {
  const s = copy(state);
  const m = matchOf(s, id);
  if (!m || !m.over || !m.offered || m.winner !== id || m.until <= now) return fail(state, "too late for a best of 3");
  m.best = 3;
  m.over = false;
  delete m.winner;
  delete m.offered;
  m.round++;
  m.until = now + ROUND_MS;
  return done(s, [m.a, m.b].map((p) => [p, { t: "rps", kind: "start", vs: other(m, p), ...view(m) }]));
}

/**
 * A player leaves the game: walks away, closes the tab, says no to a best of 3, goes to another
 * scene, or takes back an invite. Their invites go, and their match ends for the other one too.
 */
export function quit(state, id, reason = "left") {
  const s = copy(state);
  const out = [];
  for (const i of s.invites) {
    if (i.from === id) out.push([i.to, { t: "rps", kind: "gone", from: id }]);
    if (i.to === id) out.push([i.from, { t: "rps", kind: "end", vs: id, reason }]);
  }
  s.invites = s.invites.filter((i) => i.from !== id && i.to !== id);
  delete s.lastInvite[id];
  const m = matchOf(s, id);
  if (m) {
    s.matches = s.matches.filter((x) => x !== m);
    out.push([other(m, id), { t: "rps", kind: "end", vs: id, reason }]);
    out.push([id, { t: "rps", kind: "end", vs: other(m, id), reason }]);
  }
  return done(s, out);
}

/**
 * Whatever ran out of time by `now`: invites, rounds (whoever picked wins the match; if nobody
 * did, it just ends) and the wait for a best of 3.
 */
export function expire(state, now) {
  const s = copy(state);
  const out = [];
  for (const i of s.invites) {
    if (i.until > now) continue;
    out.push([i.from, { t: "rps", kind: "end", vs: i.to, reason: "timeout" }], [i.to, { t: "rps", kind: "gone", from: i.from }]);
  }
  s.invites = s.invites.filter((i) => i.until > now);
  for (const [id, at] of Object.entries(s.lastInvite)) if (now - at >= INVITE_COOLDOWN_MS) delete s.lastInvite[id];
  for (const [key, until] of Object.entries(s.declined)) if (until <= now) delete s.declined[key];
  for (const m of [...s.matches]) {
    if (m.until > now) continue;
    s.matches = s.matches.filter((x) => x !== m);
    if (m.over) {
      for (const p of [m.a, m.b]) out.push([p, { t: "rps", kind: "end", vs: other(m, p), reason: "done" }]);
      continue;
    }
    const picked = [m.a, m.b].filter((p) => m.picks[p]);
    const winner = picked.length === 1 ? picked[0] : null;
    for (const p of [m.a, m.b]) out.push([p, { t: "rps", kind: "end", vs: other(m, p), reason: "timeout", winner }]);
  }
  return done(s, out);
}

/** The ids of everyone in the state, to drop the ones no longer connected. */
export const playersIn = (state) => new Set([...state.invites.flatMap((i) => [i.from, i.to]), ...state.matches.flatMap((m) => [m.a, m.b])]);
