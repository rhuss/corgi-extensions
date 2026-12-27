import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DAY, MAX_CONTACTS, MAX_ENTRIES, openJournal } from "./journal.mjs";
import { ManualClock } from "./testing.mjs";

let folder, clock;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "journal-"));
  clock = new ManualClock();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const file = () => join(folder, "journal.jsonl");
const entry = (id, state, more = {}) => ({
  machine: "tower",
  id,
  from: { pane: 12, conversation: "claude:a" },
  to: { machine: "mini", pane: 3, conversation: "claude:b" },
  sent: clock.now(),
  at: clock.now(),
  state,
  ...more,
});

test("the last line for a message counts, also after a restart", () => {
  const journal = openJournal(folder, clock);
  journal.append(entry("m-1", "delivering"));
  journal.append(entry("m-1", "delivered"));
  journal.append(entry("m-2", "delivering"));
  journal.append(entry("m-2", "waiting"));
  assert.equal(journal.get("tower", "m-1").state, "delivered");
  assert.equal(journal.get("tower", "m-2"), null);
  assert.equal(journal.get("laptop", "m-1"), null);
  const again = openJournal(folder, clock);
  assert.equal(again.get("tower", "m-1").state, "delivered");
  assert.equal(again.get("tower", "m-2"), null);
});

test("a delivery that a restart interrupted has an unknown outcome", () => {
  openJournal(folder, clock).append(entry("m-1", "delivering"));
  assert.equal(openJournal(folder, clock).get("tower", "m-1").state, "unknown");
});

test("a line cut off by a crash is skipped and damages no later one", () => {
  openJournal(folder, clock).append(entry("m-1", "delivered"));
  appendFileSync(file(), '{"machine":"tower","id":"m-2","sta');
  const journal = openJournal(folder, clock);
  journal.append(entry("m-3", "delivered"));
  const again = openJournal(folder, clock);
  assert.equal(again.get("tower", "m-1").state, "delivered");
  assert.equal(again.get("tower", "m-2"), null);
  assert.equal(again.get("tower", "m-3").state, "delivered");
});

test("entries go seven days after the later of sent and outcome", () => {
  const journal = openJournal(folder, clock);
  journal.append(entry("m-1", "delivered"));
  journal.append(entry("m-2", "delivered", { sent: clock.now() + DAY / 2 }));
  clock.time += 7 * DAY + 1;
  journal.compact(() => true);
  assert.equal(journal.get("tower", "m-1"), null);
  assert.equal(journal.get("tower", "m-2").state, "delivered");
  clock.time += DAY / 2;
  assert.equal(openJournal(folder, clock).get("tower", "m-2"), null);
});

test("texts, previews and names are never stored", () => {
  const journal = openJournal(folder, clock);
  journal.append({
    ...entry("m-1", "delivered"),
    text: "SECRET",
    preview: "SECRET",
    from: { pane: 1, conversation: "claude:a", name: "SECRET" },
  });
  assert.ok(!readFileSync(file(), "utf8").includes("SECRET"));
});

test("contacts outlive their messages, but not their permission", () => {
  const journal = openJournal(folder, clock);
  journal.addContact("tower", "claude:a", "mini/claude:b");
  journal.addContact("tower", "claude:c", "mini/claude:d");
  clock.time += 30 * DAY;
  const again = openJournal(folder, clock);
  assert.ok(again.hasContact("tower", "claude:a", "mini/claude:b"));
  assert.ok(!again.hasContact("tower", "claude:a", "mini/claude:d"));
  again.compact(contact => contact.to === "mini/claude:b");
  const last = openJournal(folder, clock);
  assert.ok(last.hasContact("tower", "claude:a", "mini/claude:b"));
  assert.ok(!last.hasContact("tower", "claude:c", "mini/claude:d"));
});

test("the oldest contacts of a target go first", () => {
  const journal = openJournal(folder, clock);
  journal.write = () => {}; // A thousand flushes to disk take long.
  for (let i = 0; i <= MAX_CONTACTS; i++) journal.addContact("tower", `claude:${i}`, "mini/claude:b");
  assert.ok(!journal.hasContact("tower", "claude:0", "mini/claude:b"));
  assert.ok(journal.hasContact("tower", `claude:${MAX_CONTACTS}`, "mini/claude:b"));
});

test("recent deliveries are known after a restart", () => {
  const journal = openJournal(folder, clock);
  journal.append(entry("m-1", "delivered"));
  clock.time += 50_000;
  journal.append(entry("m-2", "delivered"));
  journal.append(entry("m-3", "refused"));
  journal.append(entry("m-4", "delivered", { machine: "laptop" }));
  clock.time += 20_000;
  assert.equal(openJournal(folder, clock).deliveredSince("tower", clock.now() - 60_000).length, 1);
});

test("append fails loudly when the file cannot be written", () => {
  const journal = openJournal(folder, clock);
  rmSync(file(), { force: true });
  mkdirSync(file());
  assert.throws(() => journal.append(entry("m-1", "delivering")));
  assert.equal(journal.get("tower", "m-1"), null);
  journal.remember(entry("m-1", "failed"));
  assert.equal(journal.get("tower", "m-1").state, "failed");
});

test("nothing from a remote machine makes a line long", () => {
  const journal = openJournal(folder, clock);
  const long = "x".repeat(100_000);
  journal.append(entry("m-1", "failed", { from: { pane: long, conversation: long, machine: long }, reason: long }));
  assert.ok(readFileSync(file(), "utf8").length < 1000);
});

test("an unreadable journal lets nothing through until it can be read", () => {
  openJournal(folder, clock).append(entry("m-1", "delivered"));
  chmodSync(file(), 0o000);
  const journal = openJournal(folder, clock);
  assert.ok(journal.failing);
  assert.throws(() => journal.append(entry("m-2", "delivering")));
  chmodSync(file(), 0o600);
  journal.check();
  assert.equal(journal.failing, "");
  assert.equal(journal.get("tower", "m-1").state, "delivered");
});

test("a folder that cannot be written does not prevent the start", () => {
  openJournal(folder, clock).append(entry("m-1", "delivered"));
  chmodSync(folder, 0o500);
  const journal = openJournal(folder, clock);
  chmodSync(folder, 0o700);
  assert.ok(journal.failing);
  assert.equal(journal.get("tower", "m-1").state, "delivered");
  journal.check();
  assert.equal(journal.failing, "");
});

test("a full journal is reported per machine", () => {
  const journal = openJournal(folder, clock);
  for (let i = 0; i < MAX_ENTRIES; i++) journal.remember(entry(`m-${i}`, "refused"));
  assert.ok(journal.isFull("tower"));
  assert.ok(!journal.isFull("laptop"));
});
