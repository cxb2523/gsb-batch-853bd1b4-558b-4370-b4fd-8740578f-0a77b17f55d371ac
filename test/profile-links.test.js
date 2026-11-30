import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLinks, shownLinks } from "../worker/links.js";
import { badName } from "../worker/moderation.js";

// as the room checks them: with the word filter
const site = (s) => cleanLinks({ site: s }, badName);
const linkedin = (s) => cleanLinks({ linkedin: s }, badName);

test("nothing typed: no links, and github stays off unless ticked", () => {
  assert.deepEqual(cleanLinks({}), { links: { github: false, linkedin: "", site: "" } });
  assert.deepEqual(cleanLinks(null), { links: { github: false, linkedin: "", site: "" } });
  assert.equal(cleanLinks({ github: "yes" }).links.github, false); // only true itself
  assert.equal(cleanLinks({ github: true }).links.github, true);
});

test("linkedin: the handle, also out of a pasted address", () => {
  assert.equal(linkedin("ana-dev").links.linkedin, "ana-dev");
  assert.equal(linkedin("https://www.linkedin.com/in/Ana-Dev/").links.linkedin, "ana-dev");
  assert.equal(linkedin("br.linkedin.com/in/ana-dev?trk=x").links.linkedin, "ana-dev");
  assert.equal(linkedin("  ").links.linkedin, "");
  for (const bad of ["a", "-ana", "ana dev", "ana..x", "<b>", "x".repeat(101), 42]) assert.ok(linkedin(bad).error, String(bad));
});

test("site: https only, cut to origin and path", () => {
  assert.equal(site("ana.dev").links.site, "https://ana.dev");
  assert.equal(site("https://www.ana.dev/portfolio/?utm=x#top").links.site, "https://www.ana.dev/portfolio");
  assert.equal(site("HTTPS://Ana.Dev").links.site, "https://ana.dev");
  assert.equal(site("").links.site, "");
});

test("site: no other scheme, ip, port, password, shortener or blocked name", () => {
  for (const bad of [
    "http://ana.dev", "javascript:alert(1)", "data:text/html,x", "ftp://ana.dev",
    "https://127.0.0.1", "https://[::1]", "https://ana.dev:8443", "https://user:pw@ana.dev", "https://localhost",
    "https://bit.ly/abc", "https://www.tinyurl.com/x", "https://router.local", "https://ana.dev\nevil.com", "https://ana.dev\\@evil.com", "https://ana .dev", "https://x.internal", "x".repeat(400), "https://pornhub.com", "https://ana.dev/" + "a".repeat(120), 42,
  ]) assert.ok(site(bad).error, String(bad));
});

test("without the word filter (the profile screen) the rest still holds", () => {
  assert.equal(cleanLinks({ site: "https://pornhub.com" }).links.site, "https://pornhub.com"); // the room refuses it
  assert.ok(cleanLinks({ site: "javascript:alert(1)" }).error);
});

test("what a profile shows: the proven login only when ticked", () => {
  assert.deepEqual(shownLinks({ github: true, linkedin: "ana", site: "https://ana.dev" }, "ana-gh"), { github: "ana-gh", linkedin: "ana", site: "https://ana.dev" });
  assert.deepEqual(shownLinks({ github: false, linkedin: "ana" }, "ana-gh"), { linkedin: "ana" });
  assert.deepEqual(shownLinks({ github: true }, "-gone-4"), {}); // a login that changed hands is not theirs to show
  assert.deepEqual(shownLinks({}, "ana-gh"), {});
  assert.deepEqual(shownLinks(undefined, "ana-gh"), {});
});
