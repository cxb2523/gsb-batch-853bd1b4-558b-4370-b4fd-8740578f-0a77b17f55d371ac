// The emotes: a small pixel-art picture that pops over a trainer's head for a couple of seconds,
// the way Gather, Habbo or Animal Crossing let you react without typing. Pure data (no DOM), so the
// server can check an emote's number against it and the tests can import it.
//
// Each picture is drawn in code from rows of letters, one letter per pixel ("." is see-through),
// like the stones and the cats: original art, nothing to load. Keys 1..6 send them, in this order.
export const EMOTES = [
  {
    id: "heart",
    label: "love",
    colors: { r: "#ff5a76", p: "#ffc2cd", d: "#c23452" },
    rows: [
      ".rr...rr.",
      "rpprrrrrr",
      "rprrrrrrr",
      "rrrrrrrrd",
      ".rrrrrrd.",
      "..rrrrd..",
      "...rrd...",
      "....d....",
    ],
  },
  {
    id: "wow",
    label: "wow",
    colors: { y: "#ffc95a", d: "#c98a1e" },
    rows: [
      "...yyd...",
      "...yyd...",
      "...yyd...",
      "...yyd...",
      "...yyd...",
      "....d....",
      ".........",
      "...yyd...",
      "...ddd...",
    ],
  },
  {
    id: "huh",
    label: "huh?",
    colors: { w: "#cfe3ff", d: "#7f9cc9" },
    rows: [
      "..wwwww..",
      ".ww...ww.",
      ".dd...ww.",
      ".....ww..",
      "....ww...",
      "....dd...",
      ".........",
      "....ww...",
      "....dd...",
    ],
  },
  {
    id: "vibe",
    label: "vibing",
    colors: { m: "#c9a7ff", d: "#8a63cf" },
    rows: [
      "...mmmmmm",
      "...mmmmmm",
      "...m....m",
      "...m....m",
      "...m....m",
      ".mmm..mmm",
      "mmmm.mmmm",
      "dddd.dddd",
      ".dd...dd.",
    ],
  },
  {
    id: "sleepy",
    label: "sleepy",
    colors: { c: "#9fe3f0", d: "#5aa6b8" },
    rows: [
      "ccccc....",
      "...cd....",
      "..cd.....",
      ".cd......",
      "ccccc.ccc",
      "......cd.",
      ".....cd..",
      "......ccc",
    ],
  },
  {
    id: "yay",
    label: "yay",
    colors: { y: "#ffe27a", w: "#fffbe6", d: "#d4a52a" },
    rows: [
      "....y....",
      "...yyy...",
      "yyyywyyyy",
      ".yyyyyyd.",
      "..yyyyd..",
      "..yyddd..",
      ".yd...dd.",
    ],
  },
];

// the emote's number from a message, or -1 if it isn't one (the server trusts nothing from the client)
export const emoteIndex = (e) => (Number.isInteger(e) && e >= 0 && e < EMOTES.length ? e : -1);

// how long an emote stays over the head (the CSS animation in emotes.css lasts as long)
export const EMOTE_MS = 2200;
// one emote at a time from the same trainer: sending faster than this does nothing
export const EMOTE_EVERY_MS = 600;
