// worker/rps.js against a stand-in for the room: sockets with their players, and the storage.
import test from "node:test";
import assert from "node:assert/strict";
import { installRps } from "../worker/rps.js";
import { RPS_NEAR, RPS_FAR, ROUND_MS } from "../src/rps-rules.js";

class FakeRoom {
  constructor(players) {
    this.sockets = players.map((p) => ({
      p: { joinedAt: 1, room: "lobby", x: 0, z: 0, name: p.id.toUpperCase(), color: "", ...p },
      sent: [],
      deserializeAttachment() { return this.p; },
      send(s) { this.sent.push(JSON.parse(s)); },
    }));
    const kept = new Map();
    this.state = { storage: { get: async (k) => structuredClone(kept.get(k)), put: async (k, v) => void kept.set(k, structuredClone(v)) } };
  }
  openSockets() { return this.sockets.filter((ws) => !ws.p.left); }
  ws(id) { return this.sockets.find((w) => w.p.id === id); }
  say(id, m) { const ws = this.ws(id); return this.rpsMessage(ws, ws.p, { t: "rps", ...m }); }
  got(id) { const ws = this.ws(id); const out = ws.sent; ws.sent = []; return out; }
}
installRps(FakeRoom, { roomOf: (p) => p.room || "lobby" });

const room = (...extra) => new FakeRoom([{ id: "a" }, { id: "b", x: 3 }, { id: "c", x: 1 }, ...extra]);

test("a full match reaches only its two players; a third one nearby sees nothing", async () => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  assert.deepEqual(r.got("b").map((m) => m.kind), ["invite"]);
  assert.deepEqual(r.got("a").map((m) => m.kind), ["sent"]);
  await r.say("b", { action: "accept", id: "a" });
  await r.say("a", { action: "throw", pick: "rock" });
  await r.say("b", { action: "throw", pick: "paper" });
  const a = r.got("a"), b = r.got("b");
  assert.deepEqual(a.map((m) => m.kind), ["start", "picked", "result"]);
  assert.deepEqual(b.map((m) => m.kind), ["start", "ready", "result"]);
  assert.equal(b.at(-1).winner, "b");
  assert.equal(a.at(-1).canOffer, true);
  assert.deepEqual(r.got("c"), [], "c is close by and sees nothing");
});

test("the invite carries the challenger's name as the room knows it", async () => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  assert.equal(r.got("b")[0].name, "A");
});

test("refused: far away, another scene, unknown or not-joined ids, yourself", async () => {
  const r = room({ id: "far", x: RPS_NEAR + 0.1 }, { id: "lake", room: "lago" }, { id: "new", joinedAt: 0 });
  for (const id of ["far", "lake", "nobody", "new", "a", 42, "x".repeat(17)]) {
    await r.say("a", { action: "invite", id });
    const got = r.got("a");
    assert.equal(got.length, 1, String(id));
    assert.equal(got[0].kind, "error", String(id));
  }
  for (const id of ["far", "lake", "new"]) assert.deepEqual(r.got(id), []);
});

test("a bad pick or an unknown action changes nothing", async () => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  await r.say("b", { action: "accept", id: "a" });
  r.got("a"), r.got("b");
  await r.say("a", { action: "throw", pick: "lizard" });
  await r.say("a", { action: "throw", pick: { toString: 1 } });
  assert.deepEqual(r.got("a").map((m) => m.kind), ["error", "error"]);
  await r.say("a", { action: "explode" });
  assert.deepEqual(r.got("a"), []);
  assert.deepEqual(r.got("b"), []);
});

test("walking too far apart ends the match for both", async () => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  await r.say("b", { action: "accept", id: "a" });
  r.got("a"), r.got("b");
  r.ws("b").p.x = RPS_FAR + 1;
  await r.say("a", { action: "tick" });
  assert.equal(r.got("a")[0].reason, "far");
  assert.equal(r.got("b")[0].reason, "far");
});

test("a player leaving ends the match; the sweep drops whoever is gone", async () => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  await r.say("b", { action: "accept", id: "a" });
  r.got("a"), r.got("b");
  r.ws("a").p.left = true;
  await r.rpsLeave("a");
  assert.equal(r.got("b")[0].reason, "left");
  // a match whose players vanished without a leave (a restart): the alarm's sweep clears it
  const r2 = room();
  await r2.say("a", { action: "invite", id: "b" });
  await r2.say("b", { action: "accept", id: "a" });
  r2.ws("b").p.left = true;
  await r2.rpsSweep(Date.now());
  assert.equal(r2.got("a").at(-1).reason, "left");
  assert.equal((await r2.rpsLoad()).matches.length, 0);
});

test("the round's time runs out on the room's clock", async (t) => {
  const r = room();
  await r.say("a", { action: "invite", id: "b" });
  await r.say("b", { action: "accept", id: "a" });
  await r.say("a", { action: "throw", pick: "scissors" });
  r.got("a"), r.got("b");
  await r.say("b", { action: "tick" }); // too early: nothing
  assert.deepEqual(r.got("b"), []);
  const later = Date.now() + ROUND_MS + 1000;
  t.mock.method(Date, "now", () => later);
  await r.say("b", { action: "tick" });
  const end = r.got("b")[0];
  assert.equal(end.reason, "timeout");
  assert.equal(end.winner, "a");
});

test("several players leaving in the same moment: no update is lost", async () => {
  const r = new FakeRoom([{ id: "a" }, { id: "b", x: 3 }, { id: "x", x: 20 }, { id: "y", x: 22 }]);
  await r.say("a", { action: "invite", id: "b" });
  await r.say("b", { action: "accept", id: "a" });
  await r.say("x", { action: "invite", id: "y" });
  await r.say("y", { action: "accept", id: "x" });
  r.got("b"), r.got("y");
  r.ws("a").p.left = r.ws("x").p.left = true;
  // like leave() for several sockets in one alarm: started together, not awaited one by one
  await Promise.all([r.rpsLeave("a"), r.rpsLeave("x")]);
  assert.equal((await r.rpsLoad()).matches.length, 0);
  assert.equal(r.got("b").length, 1);
  assert.equal(r.got("y").length, 1);
});

test("a failing step doesn't stop the ones after it", async () => {
  const r = room();
  const boom = r.rpsStep(async () => { throw new Error("boom"); });
  await assert.rejects(boom);
  await r.say("a", { action: "invite", id: "b" });
  assert.deepEqual(r.got("b").map((m) => m.kind), ["invite"]);
});
