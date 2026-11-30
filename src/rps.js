// Rock, paper, scissors with someone close by: the screens. The room runs the game (worker/rps.js, rules
// in src/rps-rules.js) and tells only the two players; nobody else sees the invite, the picks or the
// result. Here: the challenge button on a player's profile, the invite card, a small panel with the
// three hands (or keys 1, 2, 3) and the countdown, and the hands over both heads at the end.
import "./rps.css";
import { PICKS, RPS_NEAR, RPS_FAR } from "./rps-rules.js";

const HAND = { rock: "✊", paper: "✋", scissors: "✌️" };
const KEYS = { 1: "rock", 2: "paper", 3: "scissors" };
// The room drops a message past its limit without a word (the "other" budget, shared by one network:
// two players on the same Wi-Fi spend it together). So what is pressed waits for the room's answer, and
// can be pressed again when none comes in this long.
const RETRY_MS = 1500;
const svg = (d) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
// a fist with a spark: "let's play"
const ICON_CHALLENGE = svg('<path d="M7 11V8.5a1.5 1.5 0 0 1 3 0V11m0-3a1.5 1.5 0 0 1 3 0v3m0-2a1.5 1.5 0 0 1 3 0v4.5A5.5 5.5 0 0 1 10.5 19H10a5 5 0 0 1-5-5v-2a1.5 1.5 0 0 1 2-1.4"/><path d="M19 3v3M17.5 4.5h3"/>');

const $ = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};

/**
 * @param {object} game what the screens need from the game:
 *   send(msg) -> boolean, myId() -> string, player(id) -> { name, color, x, z } | null (another player
 *   in this scene), me() -> { x, z }, say(text) (a system line in the chat), paintName(el, color),
 *   handOver(id, text) (a speech bubble over that player, or over you with your own id),
 *   canUseKeys() -> boolean (not typing, not on the start screen), touch (no keyboard),
 *   roomNow() -> the room's clock (every `until` is on it)
 */
export function createRps(game) {
  const invites = document.querySelector("#invites") || document.body.appendChild($("div", { id: "invites" }));
  const panel = $("div", { id: "rps", className: "glass", hidden: true });
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "rock, paper, scissors");
  invites.append(panel); // at the top, in the same stack as the invite cards

  // the match on screen: { vs, best, round, wins, until, mine, theyPicked, over, winner, canOffer, offer, offered }
  // or a challenge waiting for an answer: { vs, waiting: true, until }
  let match = null;
  let lastTick = 0; // when the room was last asked to check the time or the distance
  // the other player's name, remembered: once they leave the room the game still knows who it was
  const known = new Map();
  const nameOf = (id) => {
    const n = game.player(id)?.name;
    if (n) known.set(id, n);
    return n || known.get(id) || "the other player";
  };
  const colorOf = (id) => game.player(id)?.color || "";
  const named = (id, name = nameOf(id), color = colorOf(id)) => {
    const b = $("b", { textContent: name }); // textContent: a name is a player's text
    game.paintName(b, color);
    return b;
  };
  const send = (action, more = {}) => game.send({ t: "rps", action, ...more });

  // ---- the challenge button, on another player's profile ----
  function challengeButton(id) {
    const o = game.player(id), me = game.me();
    const near = Math.hypot(o.x - me.x, o.z - me.z) <= RPS_NEAR;
    const label = near ? "challenge to rock, paper, scissors" : "rock, paper, scissors: walk closer to challenge them";
    const b = $("button", { className: "ico main", type: "button", innerHTML: ICON_CHALLENGE, title: label, disabled: !near });
    b.setAttribute("aria-label", label);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      b.blur();
      // the profile gets out of the way of the game
      if (send("invite", { id })) b.closest(".social-card")?.setAttribute("hidden", "");
    });
    return b;
  }

  // ---- an invite to you ----
  function invited(m) {
    cardOf(m.from)?.remove();
    const card = $("div", { className: "glass invite rps-invite", title: "challenges you to rock, paper, scissors" },
      $("span", { className: "glyph", textContent: HAND.rock }), named(m.from, String(m.name || nameOf(m.from)), String(m.color || colorOf(m.from))), $("small", { textContent: "rock, paper, scissors?" }));
    card.dataset.rps = m.from;
    const answer = (action, label, cls, text) => {
      const b = $("button", { className: "ico " + cls, type: "button", textContent: text, title: label });
      b.setAttribute("aria-label", label);
      // the room's answer takes the card away ("start" or "gone"); without one it comes back
      b.addEventListener("click", () => {
        if (!send(action, { id: m.from })) return;
        card.hidden = true;
        setTimeout(() => (card.hidden = false), RETRY_MS);
      });
      return b;
    };
    card.append(answer("accept", "play", "main", "✓"), answer("decline", "no, thanks", "danger", "✕"));
    invites.insertBefore(card, panel);
    setTimeout(() => card.remove(), Math.max(0, (m.until ?? 0) - roomNow()) || 30_000);
  }
  const cardOf = (from) => [...invites.querySelectorAll(".rps-invite")].find((el) => el.dataset.rps === from);

  // every `until` is on the room's clock
  const roomNow = () => game.roomNow();

  // ---- the panel ----
  function draw() {
    if (!match) return void (panel.hidden = true);
    panel.hidden = false;
    const close = $("button", { className: "ico close", type: "button", textContent: "✕", title: match.waiting ? "take the challenge back" : "leave the game" });
    close.setAttribute("aria-label", close.title);
    close.addEventListener("click", () => (send("cancel"), end()));
    const title = $("header", {}, $("span", { textContent: "rock, paper, scissors · " }), named(match.vs), close);
    const parts = [title];
    if (match.waiting) {
      parts.push($("p", { className: "status", textContent: "waiting for them to accept…" }), $("p", { className: "time" }));
      return void (panel.replaceChildren(...parts), tick());
    }
    const me = game.myId();
    const score = $("p", { className: "score" }, `${match.wins?.[me] ?? 0} – ${match.wins?.[match.vs] ?? 0}`,
      $("small", { textContent: match.best === 3 ? " · best of 3" : " · one round" }));
    parts.push(score);
    if (!match.over) {
      const hands = $("div", { className: "hands" });
      PICKS.forEach((pick, i) => {
        const chosen = match.mine || match.sending;
        const b = $("button", { type: "button", className: "hand" + (chosen === pick ? " on" : ""), disabled: !!chosen },
          $("span", { textContent: HAND[pick] }), $("small", { textContent: game.touch ? pick : `${i + 1} ${pick}` }));
        b.setAttribute("aria-label", pick);
        b.addEventListener("click", () => (b.blur(), pickHand(pick)));
        hands.append(b);
      });
      const status = match.sending && !match.mine ? "…" : match.mine ? (match.theyPicked ? "…" : "waiting for their pick") : match.theyPicked ? "they picked: your turn" : "pick one";
      parts.push(hands, $("p", { className: "status", textContent: status }), $("p", { className: "time" }));
    } else {
      parts.push($("p", { className: "status", textContent: match.lastLine || "" }));
      const row = $("div", { className: "after" });
      if (match.offer) {
        row.append($("small", { textContent: "best of 3?" }), button("yes", "main", () => send("best-of-3-yes")), button("no", "", () => (send("cancel"), end())));
      } else if (match.canOffer && !match.offered) {
        // asked once; the room's answer ("offered") changes the panel
        row.append(button("best of 3?", "main", (b) => {
          if (!send("best-of-3")) return;
          b.disabled = true;
          setTimeout(() => (b.disabled = false), RETRY_MS);
        }));
      } else if (match.offered) row.append($("small", { textContent: "asked for a best of 3…" }));
      if (row.childElementCount) parts.push(row, $("p", { className: "time" }));
    }
    panel.replaceChildren(...parts);
    tick();
  }
  const button = (text, cls, fn) => {
    const b = $("button", { type: "button", className: "word " + cls, textContent: text });
    b.addEventListener("click", () => (b.blur(), fn(b)));
    return b;
  };
  // the pick is yours once the room says so ("picked"); until then the hands wait, and come back if
  // the room never got it
  function pickHand(pick) {
    if (!match || match.waiting || match.over || match.mine || match.sending) return;
    if (!send("throw", { pick })) return;
    const m = match;
    m.sending = pick;
    draw();
    setTimeout(() => {
      if (match !== m || m.mine || m.sending !== pick) return;
      m.sending = null;
      draw();
    }, RETRY_MS);
  }

  // the countdown; at 0 the room is asked to check (it trusts its own clock, not ours)
  let timer = 0;
  function tick() {
    clearInterval(timer);
    timer = 0;
    if (!match) return;
    const show = () => {
      if (!match) return clearInterval(timer);
      const left = Math.max(0, Math.ceil((match.until - roomNow()) / 1000));
      const el = panel.querySelector(".time");
      if (el) el.textContent = `${left}s`;
      // time up, or walked too far apart: ask the room (it checks with its own clock and positions),
      // again every 2 s until it answers
      const o = !match.waiting && game.player(match.vs);
      const me = game.me();
      const far = o && Math.hypot(o.x - me.x, o.z - me.z) > RPS_FAR;
      if ((left === 0 || far) && Date.now() - lastTick > 2000) {
        lastTick = Date.now();
        send("tick");
      }
    };
    show();
    timer = setInterval(show, 250);
  }
  function end() {
    match = null;
    clearInterval(timer);
    timer = 0;
    draw();
  }

  // the hands over both heads, on these two screens only
  function showHands(picks) {
    for (const [id, pick] of Object.entries(picks || {})) if (HAND[pick]) game.handOver(id, HAND[pick]);
  }

  const ENDED = {
    declined: (vs) => `${vs} said no to rock, paper, scissors`,
    busy: (vs) => `${vs} can't play right now`,
    left: (vs) => `the rock, paper, scissors with ${vs} is over`,
    far: (vs) => `you and ${vs} walked too far apart: game over`,
    done: () => "",
  };

  /** A message from the room: true if it was this game's. */
  function onMessage(m) {
    if (m.t !== "rps") return false;
    const me = game.myId();
    switch (m.kind) {
      case "invite":
        invited(m);
        break;
      case "gone":
        cardOf(m.from)?.remove();
        break;
      case "sent":
        nameOf(m.to);
        match = { vs: m.to, waiting: true, until: m.until };
        game.say(`you challenged ${nameOf(m.to)} to rock, paper, scissors`);
        draw();
        break;
      case "start": {
        for (const el of invites.querySelectorAll(".rps-invite")) el.remove(); // playing now: no other challenges
        const again = match && match.vs === m.vs && !match.waiting;
        nameOf(m.vs);
        match = { vs: m.vs, best: m.best, round: m.round, wins: m.wins, until: m.until, mine: null, theyPicked: false, over: false };
        game.say(again ? `best of 3 with ${nameOf(m.vs)}: first to 2` : `rock, paper, scissors with ${nameOf(m.vs)}: pick one (${game.touch ? "tap a hand" : "1, 2 or 3"})`);
        draw();
        break;
      }
      case "picked":
        if (match && !match.waiting) (match.mine = m.pick), draw();
        break;
      case "ready":
        if (match && !match.waiting) (match.theyPicked = true), draw();
        break;
      case "result": {
        if (!match || match.vs !== m.vs) match = { vs: m.vs };
        showHands(m.picks);
        const mine = m.picks?.[me], theirs = m.picks?.[m.vs];
        const line = !m.winner ? `${HAND[mine]} ${HAND[theirs]} a tie: again!`
          : m.winner === me ? `${HAND[mine]} beats ${HAND[theirs]}: you win${m.over ? "!" : " the round"}`
          : `${HAND[theirs]} beats ${HAND[mine]}: ${nameOf(m.vs)} wins${m.over ? "" : " the round"}`;
        game.say(line);
        Object.assign(match, { best: m.best, round: m.round, wins: m.wins, until: m.until, mine: null, sending: null, theyPicked: false, over: m.over, winner: m.winner, canOffer: m.canOffer, lastLine: line });
        if (m.over && !m.canOffer && m.best === 3) {
          // a best of 3 is over: the panel shows the result a moment, then goes
          setTimeout(() => match?.over && match.best === 3 && end(), 4000);
        }
        draw();
        break;
      }
      case "offer":
        if (match) (match.offer = true), (match.until = m.until);
        game.say(`${nameOf(m.from)} wants a best of 3`);
        draw();
        break;
      case "offered":
        if (match) (match.offered = true), (match.until = m.until);
        draw();
        break;
      case "end": {
        cardOf(m.vs)?.remove();
        const vs = nameOf(m.vs);
        let line = (ENDED[m.reason] || ENDED.left)(vs);
        if (m.reason === "timeout") line = match?.waiting ? `${vs} didn't answer the challenge` : m.winner === me ? `${vs} didn't pick in time: you win` : m.winner ? `you didn't pick in time: ${vs} wins` : "nobody picked: game over";
        if (line) game.say(line);
        if (!match || match.vs === m.vs) end();
        break;
      }
      case "error":
        game.say(String(m.msg || "can't do that now"));
        break;
    }
    return true;
  }

  // 1, 2, 3: rock, paper, scissors, while a round waits for your pick
  const picking = () => !!match && !match.waiting && !match.over && !match.mine && !match.sending;
  addEventListener("keydown", (e) => {
    if (!picking() || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!KEYS[e.key] || !game.canUseKeys()) return;
    e.preventDefault();
    pickHand(KEYS[e.key]);
  });

  return {
    onMessage,
    picking, // a round waits for your hand: 1, 2, 3 are taken

    // the buttons for a player's profile: a challenge, for another player in this scene
    actionsFor(seen) {
      const id = seen?.id;
      return id && id !== game.myId() && game.player(id) ? [challengeButton(id)] : [];
    },
    // the connection closed or you went to another scene: the room ends the game, the screens go
    reset() {
      for (const el of invites.querySelectorAll(".rps-invite")) el.remove();
      end();
    },
  };
}
