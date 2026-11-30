# ADR 019: Links and likes on a profile

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-29 |
| **Deciders** | Yudi Ganeko |

## Context

People leave the lobby open while they study or work, and some of them meet there: devs looking for
a job, a freelance, someone to build with. A profile (ADR 014) says who someone is in the game, but
not where to find them outside it, and nothing on it says that other players liked meeting them.

Two things were asked for:

- **Links**, so a conversation in town can carry on somewhere else.
- **Likes on a profile**, given by the players who are there, and never twice by the same one.

## Decision

- **Three links, all optional:** GitHub, LinkedIn and one site. They are set by the profile's owner
  (a link button on their own profile) and shown to everyone as small chips that open in a new tab.
  - **GitHub is a tick box, not a text field.** Ticked, the profile shows the login proven at the
    GitHub login, so nobody can show someone else's. It is off by default: until now the login was
    shown to its owner only, and it stays that way for whoever does not tick it.
  - **LinkedIn is a handle**, the part after `linkedin.com/in/` (a pasted address is cut down to it),
    so the address is always LinkedIn's.
  - **The site is any `https` address**, kept as its origin and path only. An IP, a port, a password
    in the address, a link shortener (it hides where a link goes) or a name the word filter refuses is
    not allowed.
  - The rules are one pure module, `worker/links.js`: the room checks with it before saving, and the
    profile screen runs the same rules to say what is wrong before sending.
- **A like is one per account.** Only someone with an account can like (a guest has nothing that
  keeps it from liking again from a fresh browser); a tap likes, another takes it back, and nobody
  likes their own profile. A guest sees the count.
- **Both live in D1** (`worker/accounts.js`), next to the account, since a profile is the same in
  every room:
  - `accounts.links`: one JSON column, added to databases made before it on the next start (the
    same way as `bio`).
  - `profile_likes (from_n, to_n)`: one row per like. Its primary key is the pair and a `CHECK`
    refuses `from_n = to_n`, so the database itself keeps a like to one per account and none on
    yourself, whatever the code does. An index on `to_n` makes the count one index range.
- **The count moves at once on the screen**, and the room answers with the profile again, with the
  real count. Nothing is broadcast: whoever opens the profile next reads it.
- New messages go through the room's WebSocket like the rest of the profile (`links`,
  `profile-like`), under the same per-IP rate limit (`social`).

## Consequences

- A conversation started in the lobby can go on outside it, without anybody's login shown that did
  not choose it.
- The likes can't be run up from one account. Someone with several GitHub accounts can still like
  once from each; that costs a real GitHub account per like, and the admin can ban them.
- A site link is a link from someone in the room. It shows its address, opens in a new tab with
  `noopener noreferrer nofollow ugc` and has to pass the rules above, but a site of its own can still
  be anything: that is the price of letting people link their portfolio.
- Counting with `COUNT(*)` on the index is fine for the hundreds of accounts the game has; a profile
  with very many likes would want a counter column instead.
