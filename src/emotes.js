// Emotes over the head: the picture pops in, floats up a little and fades (emotes.css), on top of
// the 3D scene like the chat bubbles. Who sends one sees it at once; the room relays it to the others
// of the same scene, and nothing is kept: someone who joins later doesn't see old ones.
// The pictures are in emote-list.js; main.js says where a head is on the screen and sends the message.
import { EMOTES, EMOTE_MS } from "./emote-list.js";
import "./emotes.css";

const SCALE = 3; // screen pixels per picture pixel

// each picture drawn once on a canvas, kept as an image URL for the bubbles and the picker
const images = EMOTES.map(({ rows, colors }) => {
  const cv = Object.assign(document.createElement("canvas"), { width: rows[0].length, height: rows.length });
  const c = cv.getContext("2d");
  rows.forEach((row, y) => [...row].forEach((k, x) => colors[k] && ((c.fillStyle = colors[k]), c.fillRect(x, y, 1, 1))));
  return { url: cv.toDataURL(), w: cv.width, h: cv.height };
});

function picture(i) {
  const { url, w, h } = images[i];
  return Object.assign(document.createElement("img"), { src: url, width: w * SCALE, height: h * SCALE, alt: "", draggable: false });
}

/**
 * place(owner): where above that owner's head the emote goes, as { x, y } in screen pixels, or null
 * when the owner is gone. Returns pop(owner, i) to show one and update() to call every frame.
 */
export function createEmotes({ place }) {
  const shown = new Map(); // owner -> { el, until }

  function pop(owner, i) {
    if (!images[i]) return;
    shown.get(owner)?.el.remove(); // a new one replaces the one still floating
    const el = Object.assign(document.createElement("div"), { className: "emote" });
    el.setAttribute("aria-hidden", "true");
    el.dataset.emote = EMOTES[i].id;
    el.append(picture(i));
    document.body.append(el);
    shown.set(owner, { el, until: performance.now() + EMOTE_MS });
    update();
  }

  function update() {
    const now = performance.now();
    for (const [owner, s] of shown) {
      const at = now < s.until ? place(owner) : null;
      if (!at) {
        s.el.remove();
        shown.delete(owner);
        continue;
      }
      s.el.style.left = `${at.x}px`;
      s.el.style.top = `${at.y}px`;
    }
  }

  return { pop, update };
}

/**
 * The picker: a row of the six emotes that opens from a button in the top card (the only way on a
 * phone, where there are no number keys). onPick(i) is called with the emote chosen.
 */
export function createEmotePicker(button, onPick) {
  const row = Object.assign(document.createElement("div"), { id: "emote-picker", className: "glass" });
  row.setAttribute("role", "menu");
  row.hidden = true;
  EMOTES.forEach((e, i) => {
    const b = Object.assign(document.createElement("button"), { type: "button", title: `${e.label} (${i + 1})` });
    b.setAttribute("role", "menuitem");
    b.setAttribute("aria-label", e.label);
    b.dataset.key = i + 1;
    b.append(picture(i));
    b.addEventListener("click", () => {
      onPick(i);
      b.blur(); // give the keyboard back to the game
    });
    row.append(b);
  });
  (button.closest(".tools") || button).after(row);

  const open = (on) => {
    row.hidden = !on;
    button.classList.toggle("on", on);
  };
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    open(row.hidden);
    button.blur();
  });
  // a click anywhere else (or Esc) closes it; picking one keeps it open, to send a few in a row
  addEventListener("pointerdown", (e) => {
    if (!row.hidden && !row.contains(e.target) && !button.contains(e.target)) open(false);
  });
  addEventListener("keydown", (e) => e.key === "Escape" && open(false));
  return { close: () => open(false) };
}
