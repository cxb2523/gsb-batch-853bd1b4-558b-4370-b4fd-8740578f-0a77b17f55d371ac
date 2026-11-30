# ADR 018: Rock, paper, scissors between two players, private

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-28 |
| **Deciders** | Yudi Ganeko |

## Context

The lobby is for relaxing, and players who meet in it had nothing to do together but talk. A quick
game of rock, paper, scissors fits: a few seconds long, no board, no rules to learn. It must stay
calm: nobody should get a challenge they didn't want to see, a game between two people shouldn't
fill everyone else's screen, and a player who walks off or closes the tab mid-game shouldn't leave
the other one stuck.

The picks are secret until both are in, so the room has to keep them; a client can't be trusted
to reveal its own pick only after seeing the other one.

## Decision

**A match is between two players in the same scene, close to each other, and only they see it.**

- **Challenge from the profile.** Click a player's name (over the trainer or in the chat) and the
  profile has a challenge button, for guests too. The room accepts it only for a player in the same
  scene within `RPS_NEAR` (10 units). They get a card to accept or decline; it lasts 30 s. After a
  no, the same player can't challenge them again for a minute.
- **One round, then maybe a best of 3.** Both pick (buttons, or 1, 2, 3) within 15 s. The room
  tells the other player that you picked, not what, and sends the result to both when both are in.
  A tie plays the round again. After a one-round match, **only the loser** may ask for a best of 3;
  if the winner says yes, the round played counts as the first, and it goes on until someone has 2.
- **Private.** Every message goes only to the two players: invite, picks, result. The hands show in
  speech bubbles over both trainers on those two screens only.
- **Ends cleanly.** A declined invite, a round nobody finished in time (whoever picked wins; if
  nobody did, it just ends), walking further apart than `RPS_FAR` (16 units), leaving, losing the
  connection or going through a portal all end it, and the other player is told why.
- **Where it runs.** The rules are one pure module, `src/rps-rules.js` (no three.js, no Workers),
  used by the room and tested by `npm test`. The room's side is `worker/rps.js`, installed on the
  Room like `worker/social.js`. Invites and matches live in the object's storage under `rps`, not
  in memory or on the sockets: they survive the object hibernating between messages. Storage
  operations keep other events out, but one event can start several steps (`leave()` for many
  sockets in one alarm or kick), so every step waits for the previous one (`rpsStep`).
- **Time is the room's.** Every `until` is on the room's clock. A countdown that reaches 0 on
  screen only asks the room to look (`tick`); the room decides with its own clock, and its alarm
  sweeps whatever is left over (expired, or players no longer connected).

## Alternatives considered

| Alternative | Why not |
|---|---|
| **Everyone in the scene sees the match** (hands over heads for all) | Busier screens for people who just want to sit and listen; a game between two people is theirs. |
| **State on each player's socket** (`serializeAttachment`), like a seat | A message from one player changes the other's state too; handlers that wait on D1 or GitHub re-save their own player and could overwrite it. Storage keeps both in one place. |
| **State in memory on the object** | Lost whenever the object hibernates, which can happen in the middle of a 15 s round. |
| **The client reveals its pick after the other's** | A modified client would always win. |
| **A table or seats to play at**, like the tic-tac-toe proposal | Ties the game to one place in the town; this one is played wherever two people meet, in any scene. |

## Consequences

- One new message type, `rps`, with an `action` (client) or a `kind` (room); documented in
  `worker/rps.js`. It uses the "other" rate limit, which one network shares and which drops a message
  without a word; so the screen waits for the room's answer to a pick, an invite answer or a best of 3,
  and lets it be pressed again when none comes.
- The room's storage holds at most one invite out per player, five waiting per player and one match
  per pair, all with a deadline, cleaned on every step and by the alarm.
- Nothing about a match is in `public(p)`, and a challenge to someone who is playing gets the same
  "they can't play right now" as any other refusal: other players aren't told who is in a match.
- Adding another two-player game would reuse the same pieces: a pure rules module, a few room
  methods and a panel.
