// The profile likes and links against a real SQLite (Node's own, standing in for D1).
// Skipped on a Node without node:sqlite (before 22.5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Accounts } from "../worker/accounts.js";

const sqlite = await import("node:sqlite").catch(() => null);

// the part of D1's API that worker/accounts.js uses
function fakeD1() {
  const db = new sqlite.DatabaseSync(":memory:");
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => statement(sql), batch: async (list) => Promise.all(list.map((s) => s.run())), raw: db };
}
const fakeStorage = () => ({ get: async () => 1, put: async () => {}, list: async () => new Map(), delete: async () => {} });

async function setup() {
  const accounts = new Accounts(fakeD1(), fakeStorage(), "owner");
  for (const [i, login] of ["owner", "ana", "bia"].entries()) await accounts.signIn({ login, githubId: 100 + i, email: null });
  return accounts; // owner #0, ana #1, bia #2
}

test("a like counts once per account, and can be taken back", { skip: !sqlite }, async () => {
  const a = await setup();
  assert.deepEqual(await a.likesOf(0, 1), { likes: 0, liked: false });
  await a.like(1, 0, true);
  await a.like(1, 0, true); // twice: still one
  await a.like(2, 0, true);
  assert.deepEqual(await a.likesOf(0, 1), { likes: 2, liked: true });
  assert.deepEqual(await a.likesOf(0, null), { likes: 2, liked: false }); // a guest
  await a.like(1, 0, false);
  assert.deepEqual(await a.likesOf(0, 1), { likes: 1, liked: false });
  await a.like(1, 0, false); // taking back what is not there changes nothing
  assert.deepEqual(await a.likesOf(0, 2), { likes: 1, liked: true });
});

test("the database keeps a like on your own profile out (the room refuses it before, too)", { skip: !sqlite }, async () => {
  const a = await setup();
  await a.like(1, 1, true); // CHECK (from_n <> to_n): INSERT OR IGNORE drops it
  assert.equal((await a.likesOf(1, 1)).likes, 0);
});

test("links are kept with the account, and cleared when all are empty", { skip: !sqlite }, async () => {
  const a = await setup();
  assert.deepEqual((await a.get(1)).links, {});
  await a.saveLinks(1, { github: true, linkedin: "ana", site: "https://ana.dev" });
  assert.deepEqual((await a.get(1)).links, { github: true, linkedin: "ana", site: "https://ana.dev" });
  await a.saveLinks(1, { github: false, linkedin: "", site: "" });
  assert.deepEqual((await a.get(1)).links, {});
});

test("a database from before links gets the column on its next start", { skip: !sqlite }, async () => {
  const d1 = fakeD1();
  d1.raw.exec(`CREATE TABLE accounts (n INTEGER PRIMARY KEY, github_id INTEGER UNIQUE, login TEXT NOT NULL UNIQUE, email TEXT,
    created_at INTEGER NOT NULL, name TEXT, color TEXT, gender TEXT, cap INTEGER, bio TEXT)`);
  d1.raw.exec("INSERT INTO accounts (n, github_id, login, created_at, bio) VALUES (5, 9, 'old', 1, 'hi')");
  const a = new Accounts(d1, fakeStorage(), "owner");
  const old = await a.get(5);
  assert.equal(old.bio, "hi");
  assert.deepEqual(old.links, {});
  assert.deepEqual(await a.likesOf(5, null), { likes: 0, liked: false });
});
