import test from "node:test";
import assert from "node:assert/strict";
import {
  PICKS, outcome, emptyState, invite, accept, decline, cancel, throwPick, offerBestOf3, acceptBestOf3, quit, expire, matchOf, playersIn,
  INVITE_MS, ROUND_MS, OFFER_MS, INVITE_COOLDOWN_MS, DECLINE_COOLDOWN_MS, MAX_INCOMING,
} from "../src/rps-rules.js";

const T = 1_000_000;
// messages sent to one player, by kind
const to = (r, id) => r.out.filter(([p]) => p === id).map(([, m]) => m);
const kinds = (r, id) => to(r, id).map((m) => m.kind);
// a started match between a (who invited) and b
function started(now = T) {
  const s1 = invite(emptyState(), "a", "b", now, { name: "Ana", color: "#fff" });
  return accept(s1.state, "b", "a", now + 1);
}
// one full round
const round = (state, pa, pb, now) => throwPick(throwPick(state, "a", pa, now).state, "b", pb, now + 1);

test("all nine pairs: rock beats scissors, scissors beats paper, paper beats rock", () => {
  const want = { rock: { rock: 0, paper: -1, scissors: 1 }, paper: { rock: 1, paper: 0, scissors: -1 }, scissors: { rock: -1, paper: 1, scissors: 0 } };
  for (const a of PICKS) for (const b of PICKS) assert.equal(outcome(a, b), want[a][b], `${a} vs ${b}`);
  assert.throws(() => outcome("rock", "lizard"));
});

test("an invite reaches only the one challenged, with who sent it", () => {
  const r = invite(emptyState(), "a", "b", T, { name: "Ana", color: "#fff" });
  assert.equal(r.ok, true);
  assert.deepEqual(kinds(r, "b"), ["invite"]);
  assert.equal(to(r, "b")[0].name, "Ana");
  assert.deepEqual(kinds(r, "a"), ["sent"]);
  assert.deepEqual(r.out.map(([p]) => p).sort(), ["a", "b"]); // nobody else
});

test("invites refused: yourself, too soon, someone in a match, too many waiting", () => {
  assert.equal(invite(emptyState(), "a", "a", T).ok, false);
  const s = invite(emptyState(), "a", "b", T).state;
  assert.equal(invite(s, "a", "c", T + INVITE_COOLDOWN_MS - 1).ok, false);
  const m = started().state;
  assert.equal(invite(m, "c", "a", T + 10).ok, false, "a is playing");
  assert.equal(invite(m, "a", "c", T + 10_000).ok, false, "a must finish first");
  let full = emptyState();
  for (let i = 0; i < MAX_INCOMING; i++) full = invite(full, "p" + i, "z", T).state;
  assert.equal(invite(full, "q", "z", T).ok, false);
});

test("a new invite replaces your old one, and its card goes away", () => {
  const s = invite(emptyState(), "a", "b", T).state;
  const r = invite(s, "a", "c", T + INVITE_COOLDOWN_MS);
  assert.equal(r.ok, true);
  assert.deepEqual(kinds(r, "b"), ["gone"]);
  assert.equal(r.state.invites.length, 1);
  assert.equal(r.state.invites[0].to, "c");
});

test("challenging someone who already challenged you starts the match", () => {
  const s = invite(emptyState(), "a", "b", T).state;
  const r = invite(s, "b", "a", T + 5);
  assert.equal(r.ok, true);
  assert.ok(matchOf(r.state, "a"));
  assert.deepEqual(kinds(r, "a"), ["start"]);
});

test("accept starts a one-round match; an expired or unknown invite can't be accepted", () => {
  const r = started();
  assert.equal(r.ok, true);
  const m = matchOf(r.state, "a");
  assert.equal(m.best, 1);
  assert.deepEqual(kinds(r, "a"), ["start"]);
  assert.deepEqual(kinds(r, "b"), ["start"]);
  assert.equal(to(r, "a")[0].vs, "b");
  const s = invite(emptyState(), "a", "b", T).state;
  assert.equal(accept(s, "b", "a", T + INVITE_MS).ok, false, "expired");
  assert.equal(accept(s, "c", "a", T + 1).ok, false, "not for c");
  assert.equal(accept(emptyState(), "b", "a", T).ok, false);
});

test("accepting clears every other invite of both players and tells the others", () => {
  let s = invite(emptyState(), "a", "b", T).state;
  s = invite(s, "c", "b", T).state;
  s = invite(s, "d", "a", T).state;
  const r = accept(s, "b", "a", T + 1);
  assert.equal(r.state.invites.length, 0);
  assert.deepEqual(kinds(r, "c"), ["end"]);
  assert.equal(to(r, "c")[0].reason, "busy");
  assert.deepEqual(kinds(r, "d"), ["end"]);
});

test("decline tells the challenger", () => {
  const s = invite(emptyState(), "a", "b", T).state;
  const r = decline(s, "b", "a", T + 1);
  assert.equal(r.ok, true);
  assert.equal(to(r, "a")[0].reason, "declined");
  assert.equal(r.state.invites.length, 0);
  assert.equal(decline(r.state, "b", "a", T + 2).ok, false);
});

test("after a no, the same player can't challenge them again for a while (others can)", () => {
  const s = decline(invite(emptyState(), "a", "b", T).state, "b", "a", T + 1).state;
  assert.equal(invite(s, "a", "b", T + INVITE_COOLDOWN_MS + 1).ok, false);
  assert.equal(invite(s, "c", "b", T + 2).ok, true);
  assert.equal(invite(s, "b", "a", T + 2).ok, true, "the one who said no can still challenge");
  const later = expire(s, T + 1 + DECLINE_COOLDOWN_MS).state;
  assert.equal(invite(later, "a", "b", T + 1 + DECLINE_COOLDOWN_MS).ok, true);
  assert.deepEqual(later.declined, {});
});

test("cancel takes back only your own challenge, and keeps the wait before the next one", () => {
  let s = invite(emptyState(), "a", "b", T).state;
  s = invite(s, "c", "a", T).state; // a is challenged too
  const r = cancel(s, "a");
  assert.deepEqual(kinds(r, "b"), ["gone"]);
  assert.deepEqual(kinds(r, "c"), [], "c's challenge to a stays");
  assert.equal(r.state.invites.length, 1);
  assert.equal(accept(r.state, "a", "c", T + 5).ok, true);
  assert.equal(invite(r.state, "a", "d", T + 5).ok, false, "still the 3 s wait");
});

test("cancel in a match leaves it", () => {
  const r = cancel(started().state, "b");
  assert.equal(to(r, "a")[0].reason, "left");
  assert.equal(matchOf(r.state, "a"), null);
});

test("challenging someone in a match gets the same answer as any other refusal", () => {
  const m = started().state;
  const busy = invite(m, "c", "a", T + 10);
  let full = emptyState();
  for (let i = 0; i < MAX_INCOMING; i++) full = invite(full, "p" + i, "z", T).state;
  assert.equal(busy.error, invite(full, "q", "z", T).error);
});

test("accepting takes every other card off both players' screens", () => {
  let s = invite(emptyState(), "a", "b", T).state;
  s = invite(s, "c", "b", T).state; // a card on b's screen
  s = invite(s, "d", "a", T).state; // a card on a's screen
  const r = accept(s, "b", "a", T + 1);
  assert.ok(to(r, "b").some((m) => m.kind === "gone" && m.from === "c"));
  assert.ok(to(r, "a").some((m) => m.kind === "gone" && m.from === "d"));
});

test("a pick is secret until both picked", () => {
  const s = started().state;
  const r = throwPick(s, "a", "rock", T + 10);
  assert.deepEqual(kinds(r, "b"), ["ready"]);
  assert.equal(JSON.stringify(to(r, "b")).includes("rock"), false);
  assert.deepEqual(kinds(r, "a"), ["picked"]);
});

test("picks refused: not a pick, twice, outside a match", () => {
  const s = started().state;
  assert.equal(throwPick(s, "a", "lizard", T + 10).ok, false);
  assert.equal(throwPick(s, "a", undefined, T + 10).ok, false);
  const once = throwPick(s, "a", "rock", T + 10).state;
  assert.equal(throwPick(once, "a", "paper", T + 11).ok, false);
  assert.equal(throwPick(s, "c", "rock", T + 10).ok, false);
});

test("a win ends a one-round match; only the loser may ask for a best of 3", () => {
  const r = round(started().state, "rock", "scissors", T + 10);
  const [ra] = to(r, "a"), [rb] = to(r, "b");
  assert.equal(ra.kind, "result");
  assert.equal(ra.winner, "a");
  assert.deepEqual(ra.picks, { a: "rock", b: "scissors" });
  assert.equal(ra.over, true);
  assert.equal(ra.canOffer, false);
  assert.equal(rb.canOffer, true);
  assert.equal(offerBestOf3(r.state, "a", T + 20).ok, false, "the winner can't");
  const o = offerBestOf3(r.state, "b", T + 20);
  assert.equal(o.ok, true);
  assert.deepEqual(kinds(o, "a"), ["offer"]);
  assert.equal(to(o, "a")[0].until, T + 20 + OFFER_MS, "the winner gets the whole time to answer");
  assert.equal(offerBestOf3(o.state, "b", T + 21).ok, false, "only once");
});

test("a tie plays the round again", () => {
  const r = round(started().state, "paper", "paper", T + 10);
  const [ra] = to(r, "a");
  assert.equal(ra.winner, null);
  assert.equal(ra.over, false);
  assert.equal(ra.round, 2);
  assert.ok(throwPick(r.state, "a", "rock", T + 20).ok);
});

test("best of 3: the first round counts, first to 2 wins, then the match is gone", () => {
  let s = round(started().state, "rock", "scissors", T + 10).state; // a 1-0
  s = offerBestOf3(s, "b", T + 20).state;
  assert.equal(acceptBestOf3(s, "b", T + 21).ok, false, "only the winner answers");
  const go = acceptBestOf3(s, "a", T + 21);
  assert.equal(go.ok, true);
  const [st] = to(go, "b");
  assert.equal(st.kind, "start");
  assert.equal(st.best, 3);
  assert.deepEqual(st.wins, { a: 1, b: 0 });
  let r = round(go.state, "rock", "paper", T + 30); // 1-1
  assert.equal(to(r, "a")[0].over, false);
  r = round(r.state, "scissors", "scissors", T + 40); // tie, still 1-1
  r = round(r.state, "scissors", "rock", T + 50); // b 2-1
  const [end] = to(r, "a");
  assert.equal(end.winner, "b");
  assert.equal(end.over, true);
  assert.equal(end.canOffer, false, "no best of 3 after a best of 3");
  assert.equal(matchOf(r.state, "a"), null);
});

test("a best of 3 can't be asked or accepted after its time", () => {
  let s = round(started().state, "rock", "scissors", T + 10).state;
  assert.equal(offerBestOf3(s, "b", T + 11 + OFFER_MS).ok, false);
  s = offerBestOf3(s, "b", T + 20).state;
  assert.equal(acceptBestOf3(s, "a", T + 20 + OFFER_MS).ok, false);
  assert.equal(acceptBestOf3(s, "a", T + 19 + OFFER_MS).ok, true);
});

test("time out: whoever picked wins; if nobody picked, it just ends", () => {
  const s = started().state;
  const one = expire(throwPick(s, "a", "rock", T + 10).state, T + 1 + ROUND_MS);
  assert.equal(to(one, "b")[0].reason, "timeout");
  assert.equal(to(one, "b")[0].winner, "a");
  assert.equal(matchOf(one.state, "a"), null);
  const none = expire(s, T + 1 + ROUND_MS);
  assert.equal(to(none, "a")[0].winner, null);
  assert.equal(expire(s, T + ROUND_MS).out.length, 0, "not yet");
  // a pick after the time is up doesn't count
  const late = throwPick(s, "b", "paper", T + 1 + ROUND_MS);
  assert.equal(matchOf(late.state, "b"), null);
});

test("invites and finished matches expire too", () => {
  const s = invite(emptyState(), "a", "b", T).state;
  const r = expire(s, T + INVITE_MS);
  assert.equal(r.state.invites.length, 0);
  assert.equal(to(r, "a")[0].reason, "timeout");
  assert.deepEqual(kinds(r, "b"), ["gone"]);
  const over = round(started().state, "rock", "scissors", T + 10).state;
  const e = expire(over, T + 11 + OFFER_MS);
  assert.equal(to(e, "a")[0].reason, "done");
  assert.equal(e.state.matches.length, 0);
});

test("leaving ends the match for the other and clears your invites", () => {
  let s = started().state;
  s = invite(s, "c", "d", T).state;
  s = invite(s, "e", "c", T).state;
  const r = quit(s, "a", "left");
  assert.equal(to(r, "b")[0].reason, "left");
  assert.equal(matchOf(r.state, "b"), null);
  const r2 = quit(r.state, "c", "far");
  assert.deepEqual(kinds(r2, "d"), ["gone"]);
  assert.equal(to(r2, "e")[0].reason, "far");
  assert.equal(r2.state.invites.length, 0);
  assert.equal(quit(emptyState(), "x").out.length, 0);
});

test("messages only ever go to the two players of a match", () => {
  let s = started().state;
  s = invite(s, "c", "d", T).state;
  for (const r of [throwPick(s, "a", "rock", T + 10), round(s, "rock", "paper", T + 10), quit(s, "a")])
    for (const [p] of r.out) assert.ok(["a", "b"].includes(p), `sent to ${p}`);
});

test("a refused step leaves the state as it was", () => {
  const s = started().state;
  const before = JSON.stringify(s);
  throwPick(s, "a", "lizard", T + 10);
  invite(s, "a", "c", T + 10);
  assert.equal(JSON.stringify(s), before);
});

test("playersIn lists everyone with an invite or a match", () => {
  let s = started().state;
  s = invite(s, "c", "d", T).state;
  assert.deepEqual([...playersIn(s)].sort(), ["a", "b", "c", "d"]);
});
