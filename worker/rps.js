// Rock, paper, scissors between two players close to each other (src/rps-rules.js decides; ADR 018).
// The room checks who is who and where, keeps the invites and matches in storage under "rps" (so they
// survive the object sleeping between messages), and sends each message only to the player it is
// for: nobody else sees a match.
//
// Protocol:
//   client -> server: { t: "rps", action: "invite", id }   (challenge that player: same scene, within RPS_NEAR)
//                     { t: "rps", action: "accept", id } | { t: "rps", action: "decline", id }   (answer their invite)
//                     { t: "rps", action: "throw", pick }   (rock | paper | scissors, once a round)
//                     { t: "rps", action: "best-of-3" }   (the loser of a one-round match asks for more)
//                     { t: "rps", action: "best-of-3-yes" }   (the winner says yes)
//                     { t: "rps", action: "cancel" }   (take your challenge back, or leave the match / say no to a best of 3)
//                     { t: "rps", action: "tick" }   (a countdown on screen reached 0: the room checks the time itself)
//   server -> client: { t: "rps", kind: "invite", from, name, color, until } | { kind: "gone", from }   (an invite to you, or it is gone)
//                     { kind: "sent", to, until }   (your invite is waiting)
//                     { kind: "start", vs, a, b, best, round, wins, until }   (a match or a best of 3 starts)
//                     { kind: "picked", pick } | { kind: "ready", id }   (your pick is in; the other picked, not saying what)
//                     { kind: "result", vs, picks, winner, over, canOffer, a, b, best, round, wins, until }
//                     { kind: "offer", from, until } | { kind: "offered", until }   (a best of 3 is asked for)
//                     { kind: "end", vs, reason, winner? }   (declined | busy | timeout | left | far | done; busy: they can't play now)
//                     { kind: "error", msg }
import {
  emptyState, invite, accept, decline, cancel, throwPick, offerBestOf3, acceptBestOf3, quit, expire, matchOf, playersIn,
  RPS_NEAR, RPS_FAR,
} from "../src/rps-rules.js";

const KEY = "rps";
const playerId = (v) => (typeof v === "string" && v.length > 0 && v.length <= 16 ? v : "");

export function installRps(Room, { roomOf }) {
  Object.assign(Room.prototype, {
    // Every step reads "rps", changes it and writes it back. Storage keeps other events out while it
    // works, but not two steps started by the same event (leave() runs for several sockets in one
    // alarm, kick or broadcast), so the steps wait for each other here.
    rpsStep(fn) {
      const run = (this.rpsQueue || Promise.resolve()).then(fn);
      this.rpsQueue = run.catch(() => {});
      return run;
    },
    // the joined, connected player with this connection id: { ws, p }, or null
    rpsPlayer(id) {
      if (!id) return null;
      for (const ws of this.openSockets()) {
        const p = ws.deserializeAttachment();
        if (p?.id === id && p.joinedAt && !p.left) return { ws, p };
      }
      return null;
    },
    async rpsLoad() {
      const s = await this.state.storage.get(KEY);
      return s && Array.isArray(s.invites) && Array.isArray(s.matches) && s.lastInvite ? s : emptyState();
    },
    // keeps the new state (only if it changed) and sends each message to its player
    async rpsSave(before, after, out) {
      if (JSON.stringify(before) !== JSON.stringify(after)) await this.state.storage.put(KEY, after);
      for (const [id, msg] of out) {
        const to = this.rpsPlayer(id);
        if (!to) continue;
        try { to.ws.send(JSON.stringify(msg)); } catch {}
      }
    },

    rpsMessage(ws, p, m) {
      return this.rpsStep(() => this.rpsMessageNow(ws, p, m));
    },
    async rpsMessageNow(ws, p, m) {
      const now = Date.now();
      const error = (msg) => { try { ws.send(JSON.stringify({ t: "rps", kind: "error", msg })); } catch {} };
      const before = await this.rpsLoad();
      // whatever ran out of time goes first, so nothing below acts on it
      const expired = expire(before, now);
      let s = expired.state;
      const out = [...expired.out];
      const run = (r) => {
        if (!r.ok) return error(r.error);
        s = r.state;
        out.push(...r.out);
      };
      // the same scene and close enough
      const near = (q, d) => roomOf(q) === roomOf(p) && Math.hypot(q.x - p.x, q.z - p.z) <= d;
      // a match whose other player walked away or is gone ends here
      const stillTogether = () => {
        const m = matchOf(s, p.id);
        if (!m) return true;
        const o = this.rpsPlayer(m.a === p.id ? m.b : m.a);
        if (o && near(o.p, RPS_FAR)) return true;
        run(quit(s, p.id, o ? "far" : "left"));
        return false;
      };
      const action = m.action;
      if (action === "invite" || action === "accept") {
        const t = this.rpsPlayer(playerId(m.id));
        if (!t || t.p.id === p.id) error(action === "invite" ? "they are not here" : "that challenge is gone");
        else if (!near(t.p, RPS_NEAR)) error("walk closer to them first");
        else if (action === "invite") run(invite(s, p.id, t.p.id, now, { name: p.name, color: p.color }));
        else run(accept(s, p.id, t.p.id, now));
      } else if (action === "decline") run(decline(s, p.id, playerId(m.id), now));
      else if (action === "throw") {
        if (stillTogether()) run(throwPick(s, p.id, typeof m.pick === "string" ? m.pick : "", now));
      } else if (action === "best-of-3") {
        if (stillTogether()) run(offerBestOf3(s, p.id, now));
      } else if (action === "best-of-3-yes") {
        if (stillTogether()) run(acceptBestOf3(s, p.id, now));
      } else if (action === "cancel") run(cancel(s, p.id));
      else if (action === "tick") stillTogether();
      else return;
      await this.rpsSave(before, s, out);
    },

    // the player left the room (closed the tab, lost the connection, went to another scene)
    rpsLeave(id) {
      return this.rpsStep(async () => {
        const before = await this.rpsLoad();
        const r = quit(before, id, "left");
        await this.rpsSave(before, r.state, r.out);
      });
    },

    // from the room's alarm: what ran out of time, and anyone no longer connected
    rpsSweep(now) {
      return this.rpsStep(() => this.rpsSweepNow(now));
    },
    async rpsSweepNow(now) {
      const before = await this.rpsLoad();
      const r = expire(before, now);
      let s = r.state;
      const out = [...r.out];
      for (const id of playersIn(s)) {
        if (this.rpsPlayer(id)) continue;
        const q = quit(s, id, "left");
        s = q.state;
        out.push(...q.out);
      }
      await this.rpsSave(before, s, out);
    },
  });
}
