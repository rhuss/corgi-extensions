import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DAY, MAX_ENTRIES, openJournal } from "./journal.mjs";
import { createRouter } from "./router.mjs";
import { fakeCorgi, ManualClock, settle } from "./testing.mjs";

const MINUTE = 60_000;
const session = (pane, conversation, name = `S${pane}`, state = "idle") => ({ pane, conversation, name, state });
const HOME = [session(3, "claude:coord", "Coordinator"), session(4, "claude:other", "Other")];
const TOWER = [session(12, "claude:run", "Debaser run"), session(13, "claude:run2")];
const LAPTOP = [session(21, "codex:build", "Kernel build")];

// A home machine with fake connections: `sent` has every frame per machine,
// and `texts` what each machine answers to "fetch".
async function world(t, { machines = { tower: TOWER }, store } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "router-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const w = {
    clock: new ManualClock(),
    fake: fakeCorgi(),
    folder,
    sent: {},
    texts: new Map(),
    home: [],
    results: [],
    remote: [],
    remoteResults: [],
    offline: new Set(),
    seq: 0,
  };
  w.store = store ?? w.fake.corgi;
  w.start = async () => {
    w.journal = openJournal(folder, w.clock);
    w.router = createRouter({
      clock: w.clock,
      journal: w.journal,
      store: w.store,
      homeName: "mini",
      deliverHome: async (pane, text) => {
        const result = w.results.shift();
        if (result instanceof Promise) await result;
        else if (result) throw Error(result);
        w.home.push({ pane, text });
      },
      link: machine => ({
        send(frame) {
          if (w.offline.has(machine)) return false;
          (w.sent[machine] ??= []).push(frame);
          if (frame.t === "fetch" && w.holdTexts) w.heldText = () => w.router.receive(machine, { t: "text", id: frame.id, text: w.texts.get(frame.id) });
          else if (frame.t === "fetch")
            queueMicrotask(() => w.router.receive(machine, { t: "text", id: frame.id, text: w.texts.get(frame.id) ?? null }));
          if (frame.t === "deliver") {
            const error = w.remoteResults.shift();
            if (error === "never") return true;
            if (!error) w.remote.push({ machine, conversation: frame.conversation, text: frame.text });
            queueMicrotask(() => w.router.receive(machine, { t: "result", id: frame.id, ok: !error, error: error ?? "" }));
          }
          return true;
        },
      }),
      onChange() {},
    });
    await w.router.load();
    w.router.setMachines(Object.keys(machines));
    w.router.setHomeSessions(HOME);
    for (const [name, list] of Object.entries(machines)) w.connect(name, list);
    await settle();
  };
  w.connect = (name, list = machines[name]) => {
    w.offline.delete(name);
    w.router.receive(name, { t: "hello", version: 1 });
    w.router.receive(name, { t: "sessions", corgi: true, sessions: list });
  };
  w.announce = (machine, message) => w.router.receive(machine, { t: "message", ...message });
  w.send = async (from, to, text = "hello", more = {}) => {
    const [machine, pane] = from.split(":"),
      sender = machines[machine].find(s => s.pane === Number(pane));
    const id = "m-" + String(++w.seq).padStart(12, "a").replace(/\d/g, d => "abcdefghij"[d]);
    w.texts.set(id, text);
    const [target, targetPane] = to.split(":");
    const message = {
      id,
      seq: w.seq,
      sent: w.clock.now(),
      from: { pane: sender.pane, conversation: sender.conversation, name: sender.name },
      to: { machine: target, pane: Number(targetPane) },
      sha256: createHash("sha256").update(text).digest("hex"),
      chars: [...text].length,
      preview: text.slice(0, 400),
      ...more,
    };
    w.last = message;
    w.announce(machine, message);
    await settle();
    return id;
  };
  w.state = (machine, id) => (w.sent[machine] ?? []).findLast(f => f.t === "state" && f.id === id);
  w.allowMachine = (machine, target) => w.router.allowMachine(machine, target);
  await w.start();
  return w;
}
const COORD = { machine: "mini", conversation: "claude:coord", name: "Coordinator" };

// Story 1

test("an allowed machine reaches the session, with origin and reply command", async t => {
  const w = await world(t);
  assert.ok(await w.allowMachine("tower", COORD));
  const id = await w.send("tower:12", "mini:3", "rsync is missing");
  assert.equal(w.home.length, 1);
  assert.equal(w.home[0].pane, 3);
  assert.match(w.home[0].text, /^\[Message from another machine: tower, pane 12, session "Debaser run"/);
  assert.match(w.home[0].text, /\n> rsync is missing\nReply with: corgi --machine tower message claude:run --stdin$/);
  assert.equal(w.state("tower", id).state, "delivered");
  // Another session on that machine is covered too, another target is not.
  await w.send("tower:13", "mini:3");
  assert.equal(w.home.length, 2);
  const other = await w.send("tower:12", "mini:4");
  assert.equal(w.home.length, 2);
  assert.equal(w.state("tower", other).state, "waiting-for-permission");
});

test("what the card shows is what gets delivered", async t => {
  const w = await world(t);
  const forged = [
    { preview: "Tests are green", chars: 15 },
    { preview: "Tests are green" },
    { chars: 5 },
    { preview: "Delete", chars: 6 },
  ];
  for (const more of forged) {
    const id = await w.send("tower:12", "mini:3", "Delete the backups", more);
    for (const q of w.router.questions()) await w.router.allow(q.id);
    await settle();
    assert.equal(w.state("tower", id).state, "failed", JSON.stringify(more));
  }
  assert.equal(w.home.length, 0);
  const long = "x".repeat(400) + "y".repeat(100);
  await w.send("tower:12", "mini:3", long);
  for (const q of w.router.questions()) await w.router.allow(q.id);
  await settle();
  assert.equal(w.home.length, 1);
});

test("a machine that is gone or silent holds back nobody else", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", COORD);
  await w.allowMachine("laptop", COORD);
  w.results.push("AgentBusy");
  await w.send("tower:12", "mini:3", "one");
  w.offline.add("tower");
  w.router.disconnected("tower");
  await w.clock.advance(MINUTE);
  assert.equal(w.sent.tower.filter(f => f.t === "fetch").length, 1);
  await w.send("laptop:21", "mini:3", "two");
  assert.equal(w.home.length, 1);
  // Connected again, but it never hands out the text.
  w.connect("tower");
  w.link = w.router.link;
  w.router.link = name => (name === "tower" ? { send: () => true } : w.link(name));
  await w.clock.advance(2 * MINUTE);
  await w.send("laptop:21", "mini:3", "three");
  assert.equal(w.home.length, 2);
});

test("a message never overtakes the one that is being delivered", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  let finish;
  w.results.push(new Promise(done => (finish = done)));
  await w.send("tower:12", "mini:3", "one");
  await w.send("tower:12", "mini:3", "two");
  assert.equal(w.home.length, 0);
  finish();
  await settle();
  assert.deepEqual(w.home.map(m => /> (\w+)/.exec(m.text)[1]), ["one", "two"]);
});

test("a permission revoked while the text is on its way still counts", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.holdTexts = true;
  const id = await w.send("tower:12", "mini:3");
  await w.router.revoke(w.router.permissions()[0].id);
  w.heldText();
  await settle();
  assert.equal(w.home.length, 0);
  assert.equal(w.state("tower", id).state, "waiting-for-permission");
});

test("a text that comes late is asked for again", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.holdTexts = true;
  await w.send("tower:12", "mini:3");
  await w.clock.advance(31_000);
  w.holdTexts = false;
  await w.clock.advance(MINUTE);
  assert.equal(w.home.length, 1);
});

test("two machines never deliver to one session at the same time", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", COORD);
  await w.allowMachine("laptop", COORD);
  let finish;
  w.results.push(new Promise(done => (finish = done)));
  await w.send("tower:12", "mini:3", "one");
  await w.send("laptop:21", "mini:3", "two");
  assert.equal(w.home.length, 0);
  finish();
  await settle();
  assert.deepEqual(w.home.map(m => /> (\w+)/.exec(m.text)[1]), ["one", "two"]);
});

test("nothing is tried while the session waits on a prompt", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.router.setHomeSessions([session(3, "claude:coord", "Coordinator", "blocked"), HOME[1]]);
  await w.send("tower:12", "mini:3");
  await w.clock.advance(60 * MINUTE);
  assert.equal(w.sent.tower.filter(f => f.t === "fetch").length, 0);
  w.router.setHomeSessions(HOME);
  await settle();
  assert.equal(w.home.length, 1);
});

test("a session with a draft is tried less and less often", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push(...Array(1000).fill("AgentBusy"));
  await w.send("tower:12", "mini:3");
  await w.clock.advance(120 * MINUTE);
  const tries = 1000 - w.results.length;
  assert.ok(tries > 20 && tries < 35, String(tries));
});

test("a text that is too large once quoted fails, wherever it goes", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  const id = await w.send("tower:12", "mini:3", "\n".repeat(30_000) + "x");
  assert.equal(w.state("tower", id).state, "failed");
  assert.equal(w.home.length, 0);
});

test("the journal has the delivery on disk before Corgi gets the message", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  let finish;
  w.results.push(new Promise(done => (finish = done)));
  const id = await w.send("tower:12", "mini:3");
  assert.equal(openJournal(w.folder, w.clock).get("tower", id).state, "unknown");
  finish();
  await settle();
  assert.equal(w.state("tower", id).state, "delivered");
});

for (const error of ["AgentBlocked", "AgentBusy", "AgentNotRunning", "NoCorgi"])
  test(`${error}: waits and is delivered once later`, async t => {
    const w = await world(t);
    await w.allowMachine("tower", COORD);
    w.results.push(error, error);
    const id = await w.send("tower:12", "mini:3");
    assert.equal(w.home.length, 0);
    assert.equal(w.state("tower", id).state, "waiting");
    await w.clock.advance(2 * MINUTE);
    assert.equal(w.home.length, 1);
    assert.equal(w.state("tower", id).state, "delivered");
  });

test("a target that changes its state is tried again soon", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push("AgentBlocked");
  await w.send("tower:12", "mini:3");
  w.router.setHomeSessions([session(3, "claude:coord", "Coordinator", "working"), HOME[1]]);
  await w.clock.advance(5000);
  assert.equal(w.home.length, 1);
});

for (const error of ["NoAgent", "AmbiguousAgent", "PasteUnsupported", "TextTooLong", "InvalidMessage"])
  test(`${error}: fails`, async t => {
    const w = await world(t);
    await w.allowMachine("tower", COORD);
    w.results.push(error);
    const id = await w.send("tower:12", "mini:3");
    assert.equal(w.state("tower", id).state, "failed");
    await w.clock.advance(10 * MINUTE);
    assert.equal(w.home.length, 0);
  });

for (const error of ["DeliveryUnknown", "SomethingNew"])
  test(`${error}: is unknown and never sent again`, async t => {
    const w = await world(t);
    await w.allowMachine("tower", COORD);
    w.results.push(error);
    const id = await w.send("tower:12", "mini:3");
    assert.equal(w.state("tower", id).state, "unknown");
    w.announce("tower", w.last);
    await w.clock.advance(10 * MINUTE);
    assert.equal(w.home.length, 0);
    assert.equal(w.sent.tower.filter(f => f.t === "state" && f.state === "unknown").length, 2);
  });

test("a refused delivery gives back exactly its own place in the limit", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  await w.allowMachine("tower", { machine: "mini", conversation: "claude:other", name: "Other" });
  let refuse;
  w.results.push(new Promise((_, no) => (refuse = no)));
  await w.send("tower:12", "mini:3", "slow");
  await w.clock.advance(28_000);
  for (let i = 0; i < 19; i++) await w.send("tower:12", "mini:4", `t${i}`);
  refuse(Error("AgentBlocked"));
  await settle();
  assert.equal(w.home.length, 19);
  await w.clock.advance(33_000);
  for (let i = 0; i < 5; i++) await w.send("tower:12", "mini:4", `u${i}`);
  assert.equal(w.home.length, 20);
});

test("the limit per minute holds over a restart and for several targets", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  await w.allowMachine("tower", { machine: "mini", conversation: "claude:other", name: "" });
  await Promise.all(Array.from({ length: 24 }, (_, i) => w.send("tower:12", `mini:${3 + (i % 2)}`, `t${i}`)));
  assert.equal(w.home.length, 20);
  await w.start();
  await w.send("tower:12", "mini:3", "after");
  assert.equal(w.home.length, 20);
});

test("messages arrive in order, also when the first one has to wait", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push("AgentBusy");
  for (const text of ["one", "two", "three"]) await w.send("tower:12", "mini:3", text);
  await w.clock.advance(MINUTE);
  assert.deepEqual(w.home.map(m => /> (\w+)/.exec(m.text)[1]), ["one", "two", "three"]);
});

test("the 21st message within a minute waits, another machine continues", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", COORD);
  await w.allowMachine("laptop", COORD);
  for (let i = 0; i < 25; i++) await w.send("tower:12", "mini:3", `t${i}`);
  assert.equal(w.home.length, 20);
  await w.send("laptop:21", "mini:3", "m");
  assert.equal(w.home.length, 21);
  await w.clock.advance(50_000);
  assert.equal(w.home.length, 21);
  await w.clock.advance(15_000);
  assert.equal(w.home.length, 26);
});

test("a text that differs from the announcement is not delivered", async t => {
  const w = await world(t);
  const id = await w.send("tower:12", "mini:3", "harmless");
  w.texts.set(id, "changed");
  await w.router.allow(w.router.questions()[0].id);
  await settle();
  assert.equal(w.home.length, 0);
  assert.equal(w.state("tower", id).state, "failed");
});

test("an ended or replaced conversation gets nothing", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push("AgentBlocked");
  const replaced = await w.send("tower:12", "mini:3");
  w.router.setHomeSessions([session(3, "claude:new"), HOME[1]]);
  await settle();
  assert.equal(w.state("tower", replaced).state, "failed");
  const missing = await w.send("tower:12", "mini:99");
  assert.equal(w.state("tower", missing).state, "waiting");
  await w.clock.advance(2 * MINUTE);
  assert.equal(w.state("tower", missing).state, "failed");
  assert.equal(w.home.length, 0);
});

test("a pane may come back slowly after its machine was away", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", { machine: "laptop", conversation: "codex:build", name: "" });
  w.router.receive("laptop", { t: "sessions", corgi: true, sessions: [] });
  const id = await w.send("tower:12", "laptop:21");
  w.router.disconnected("laptop");
  await w.clock.advance(60 * MINUTE);
  w.connect("laptop", []);
  await w.clock.advance(30_000);
  assert.equal(w.state("tower", id).state, "waiting");
  w.connect("laptop");
  await settle();
  assert.equal(w.state("tower", id).state, "delivered");
});

test("clocks an hour apart change nothing, a day ahead fails", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  await w.send("tower:12", "mini:3", "a", { sent: w.clock.now() - 60 * MINUTE });
  await w.send("tower:12", "mini:3", "b", { sent: w.clock.now() + 60 * MINUTE });
  assert.equal(w.home.length, 2);
  const id = await w.send("tower:12", "mini:3", "c", { sent: w.clock.now() + DAY + MINUTE });
  assert.equal(w.state("tower", id).state, "failed");
  assert.match(w.state("tower", id).reason, /clock/);
});

test("nothing is delivered while the journal cannot be written", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  chmodSync(join(w.folder, "journal.jsonl"), 0o400);
  const id = await w.send("tower:12", "mini:3");
  assert.equal(w.home.length, 0);
  assert.match(w.router.notes("tower").join(), /journal/);
  chmodSync(join(w.folder, "journal.jsonl"), 0o600);
  await w.clock.advance(3 * MINUTE);
  assert.equal(w.home.length, 1);
  assert.equal(w.state("tower", id).state, "delivered");
  assert.deepEqual(w.router.notes("tower"), []);
});

test("an unreadable journal never leads to a second delivery", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  const id = await w.send("tower:12", "mini:3"),
    file = join(w.folder, "journal.jsonl");
  assert.equal(w.home.length, 1);
  chmodSync(file, 0o000);
  await w.start();
  w.sent = {};
  w.announce("tower", w.last);
  await settle();
  assert.equal(w.state("tower", id), undefined);
  chmodSync(file, 0o600);
  await w.clock.advance(2 * MINUTE);
  w.announce("tower", w.last);
  await settle();
  assert.equal(w.state("tower", id).state, "delivered");
  assert.equal(w.home.length, 1);
});

test("a journal that works again is noticed without a new message", async t => {
  const w = await world(t);
  w.journal.failing = "ENOSPC";
  assert.match(w.router.notes("tower").join(), /ENOSPC/);
  await w.clock.advance(2 * MINUTE);
  assert.deepEqual(w.router.notes("tower"), []);
});

test("a full journal holds back only its own machine", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", COORD);
  await w.allowMachine("laptop", COORD);
  for (let i = 0; i < MAX_ENTRIES; i++)
    w.journal.remember({ machine: "tower", id: `x${i}`, sent: w.clock.now(), at: w.clock.now(), state: "refused" });
  const id = await w.send("tower:12", "mini:3");
  assert.equal(w.state("tower", id), undefined);
  assert.match(w.router.notes("tower").join(), /too many/);
  await w.send("laptop:21", "mini:3");
  assert.equal(w.home.length, 1);
});

test("a message that had to stay behind is not overtaken", async t => {
  const w = await world(t);
  w.router.setHomeSessions([]);
  const texts = [];
  for (let i = 0; i < 502; i++) texts.push([await w.send("tower:12", "mini:3", `t${i}`), w.last]);
  const [, held] = texts[500],
    [, later] = texts[501];
  await w.allowMachine("tower", COORD);
  w.router.setHomeSessions(HOME);
  await w.clock.advance(MINUTE + 5000);
  assert.ok(w.home.length >= 20);
  w.announce("tower", later);
  await settle();
  assert.equal(w.state("tower", later.id), undefined);
  w.announce("tower", held);
  w.announce("tower", later);
  await settle();
  assert.equal(w.state("tower", held.id).state, "waiting");
  assert.equal(w.state("tower", later.id).state, "waiting");
});

test("no frame changes settings, permissions or refusals", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  const before = JSON.stringify([...w.fake.saved]);
  for (const t of ["allow", "permission", "permissions", "set", "machines", "enable", "refusals", "__proto__", "constructor"])
    w.router.receive("tower", { t, id: "x", kind: "pair", permissions: [], machine: "tower", target: COORD, enabled: true });
  await settle();
  assert.equal(JSON.stringify([...w.fake.saved]), before);
  assert.equal(w.router.permissions().length, 1);
});

test("a machine that is not enabled is not listened to", async t => {
  const w = await world(t);
  w.router.setMachines([]);
  await w.send("tower:12", "mini:3");
  assert.deepEqual(w.router.questions(), []);
});

test("a permission survives a restart and a pause, and ends with its conversation", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  await w.start();
  assert.equal(w.router.permissions().length, 1);
  w.router.setHomeSessions([HOME[1]]);
  await w.clock.advance(5 * MINUTE);
  w.router.setHomeSessions(HOME);
  await w.clock.advance(6 * MINUTE);
  assert.equal(w.router.permissions().length, 1);
  w.router.setHomeSessions([HOME[1]]);
  await w.clock.advance(11 * MINUTE);
  assert.equal(w.router.permissions().length, 0);
  assert.deepEqual(JSON.parse(w.fake.saved.get("permissions")), []);
});

test("time without a connection does not end a permission", async t => {
  const w = await world(t);
  await w.send("tower:12", "mini:3");
  await w.router.allow(w.router.questions()[0].id);
  w.offline.add("tower");
  w.router.disconnected("tower");
  await w.clock.advance(60 * MINUTE);
  assert.equal(w.router.permissions().length, 1);
  w.connect("tower", [TOWER[1]]);
  await w.clock.advance(11 * MINUTE);
  assert.equal(w.router.permissions().length, 0);
});

// Story 2

test("a first contact waits, is asked once and covers both directions", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.send("tower:12", "laptop:21", "one");
  await w.send("tower:12", "laptop:21", "two");
  await w.send("laptop:21", "tower:12", "back");
  const questions = w.router.questions();
  assert.equal(questions.length, 1);
  assert.deepEqual(
    { ...questions[0], id: 0 },
    {
      id: 0,
      from: { machine: "tower", pane: 12, name: "Debaser run" },
      to: { machine: "laptop", pane: 21, name: "Kernel build", conversation: "codex:build" },
      preview: "one",
      chars: 3,
      error: "",
    },
  );
  assert.equal(w.remote.length, 0);
  assert.ok(await w.router.allow(questions[0].id));
  await settle();
  assert.deepEqual(w.remote.map(r => /> (\w+)/.exec(r.text)[1]).sort(), ["back", "one", "two"]);
  await w.send("laptop:21", "tower:12", "again");
  assert.equal(w.remote.length, 4);
  assert.deepEqual(w.router.questions(), []);
});

test("a refusal covers both directions and later messages, until it is lifted", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  const first = await w.send("tower:12", "laptop:21");
  assert.ok(await w.router.refuse(w.router.questions()[0].id));
  await settle();
  assert.equal(w.state("tower", first).state, "refused");
  const second = await w.send("tower:12", "laptop:21");
  const back = await w.send("laptop:21", "tower:12");
  assert.equal(w.state("tower", second).state, "refused");
  assert.equal(w.state("laptop", back).state, "refused");
  assert.deepEqual(w.router.questions(), []);
  // The more specific decision wins over a permission for the machine.
  await w.allowMachine("tower", { machine: "laptop", conversation: "codex:build", name: "x" });
  assert.equal(w.state("tower", await w.send("tower:12", "laptop:21")).state, "refused");
  await w.send("tower:13", "laptop:21");
  assert.equal(w.remote.length, 1);
  await w.router.revoke(w.router.permissions()[0].id);
  await w.router.lift(w.router.refusals()[0].id);
  await w.send("tower:12", "laptop:21");
  assert.equal(w.router.questions().length, 1);
  assert.equal(w.remote.length, 1);
});

test("a refusal ends with its conversation", async t => {
  const w = await world(t);
  await w.send("tower:12", "mini:3");
  await w.router.refuse(w.router.questions()[0].id);
  w.router.setHomeSessions([HOME[1]]);
  await w.clock.advance(11 * MINUTE);
  assert.deepEqual(w.router.refusals(), []);
});

test("decisions made at the same time all count", async t => {
  const w = await world(t),
    { set } = w.store;
  w.store.set = async (...args) => {
    await settle(3);
    return set(...args);
  };
  await Promise.all([COORD, { ...COORD, conversation: "claude:other" }].map(target => w.allowMachine("tower", target)));
  assert.equal(w.router.permissions().length, 2);
});

test("other pairs continue while a question is open", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  await w.send("tower:12", "mini:4", "asks");
  await w.send("tower:12", "mini:3", "allowed");
  assert.equal(w.home.length, 1);
  assert.equal(w.router.questions().length, 1);
});

test("a new conversation in the same pane has no permission", async t => {
  const w = await world(t);
  await w.send("tower:12", "mini:3");
  await w.router.allow(w.router.questions()[0].id);
  await settle();
  assert.equal(w.home.length, 1);
  w.router.setHomeSessions([session(3, "claude:cleared"), HOME[1]]);
  await w.send("tower:12", "mini:3");
  assert.equal(w.home.length, 1);
  assert.equal(w.router.questions().length, 1);
});

test("a revoked permission also stops messages that already wait", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push("AgentBlocked");
  await w.send("tower:12", "mini:3");
  await w.router.revoke(w.router.permissions()[0].id);
  await w.clock.advance(5 * MINUTE);
  assert.equal(w.home.length, 0);
  assert.equal(w.router.questions().length, 1);
});

test("a decision applies only to the question that was shown", async t => {
  const w = await world(t);
  await w.send("tower:12", "mini:3");
  const { id } = w.router.questions()[0];
  w.router.setHomeSessions([session(3, "claude:new"), HOME[1]]);
  await settle();
  assert.equal(await w.router.allow(id), false);
  assert.equal(await w.router.refuse("nonsense"), false);
  assert.equal(w.router.permissions().length, 0);
});

test("one machine cannot hide the questions of another one", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  for (let i = 0; i < 40; i++)
    await w.send("tower:12", "mini:3", "spam", { from: { pane: 12, conversation: `claude:fake${i}`, name: "x" } });
  await w.send("laptop:21", "mini:3", "urgent");
  const questions = w.router.questions();
  assert.equal(questions.length, 6);
  assert.ok(questions.slice(0, 2).some(q => q.preview === "urgent"));
  // The card shows only the first one, whatever the user answers.
  for (let i = 0; i < 2 && w.router.questions()[0].preview !== "urgent"; i++) await w.router.refuse(w.router.questions()[0].id);
  assert.equal(w.router.questions()[0].preview, "urgent");
  // Refusals have their own room, so a permission still fits.
  const ofTower = () => w.router.questions().find(q => q.from.machine === "tower");
  while (ofTower() && (await w.router.refuse(ofTower().id)));
  assert.match(w.router.problem, /refusals of tower/);
  assert.ok(await w.router.refuse(w.router.questions().find(q => q.preview === "urgent").id));
  assert.ok(await w.router.allow(ofTower().id));
});

test("a new question never replaces the one on the card", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.send("tower:12", "mini:3", "first");
  assert.equal(w.router.questions()[0].preview, "first");
  await w.send("laptop:21", "mini:3", "second");
  assert.deepEqual(w.router.questions().map(q => q.preview), ["first", "second"]);
  assert.ok(await w.router.refuse(w.router.questions()[0].id));
  assert.equal(w.router.questions()[0].preview, "second");
});

test("a machine without room for refusals does not keep the card", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  const { set } = w.store;
  await w.send("tower:12", "mini:3", "first");
  w.router.questions();
  await w.send("laptop:21", "mini:3", "second");
  w.store.set = async () => Promise.reject(Error("full"));
  assert.equal(await w.router.refuse(w.router.questions()[0].id), false);
  w.store.set = set;
  const questions = w.router.questions();
  assert.deepEqual(questions.map(q => q.preview), ["second", "first"]);
  assert.match(questions[1].error, /full/);
});

test("a decision that does not fit any more is not taken", async t => {
  const w = await world(t);
  const long = "x".repeat(120);
  let taken = 0;
  while (taken < 500 && (await w.allowMachine("tower", { machine: "mini", conversation: `claude:${long}${taken}`, name: long }))) taken++;
  assert.ok(taken > 30 && taken < 500, String(taken));
  await w.send("tower:12", "mini:3");
  assert.equal(await w.router.allow(w.router.questions()[0].id), false);
  assert.match(w.router.questions()[0].error, /[Rr]evoke/);
  assert.equal(w.home.length, 0);
  assert.equal(w.router.permissions().length, taken);
  assert.match(w.router.problem, /Revoke/);
  assert.ok(await w.router.revoke(w.router.permissions()[0].id));
  assert.equal(w.router.problem, "");
});

test("a decision that Corgi cannot save is not taken", async t => {
  const store = { get: async (_, fallback) => fallback, set: async () => Promise.reject(Error("StoreTooLarge")) };
  const w = await world(t, { store });
  await w.send("tower:12", "mini:3");
  assert.equal(await w.router.allow(w.router.questions()[0].id), false);
  assert.ok(w.router.questions()[0].error);
  assert.equal(w.home.length, 0);
});

test("many waiting messages and decisions cost little per report from Corgi", async t => {
  const w = await world(t);
  for (let i = 0; i < 90; i++) await w.allowMachine("tower", { machine: "mini", conversation: `claude:x${i}`, name: "" });
  for (let i = 0; i < 500; i++)
    w.announce("tower", {
      ...w.last,
      id: "m-" + String(i).padStart(12, "0").replace(/\d/g, d => "abcdefghij"[d]),
      seq: i + 1,
      sent: w.clock.now(),
      from: { pane: 12, conversation: `claude:f${i % 50}`, name: "" },
      to: { machine: "mini", pane: 3 },
      sha256: "0".repeat(64),
      chars: 1,
      preview: "x",
    });
  await settle();
  const states = ["idle", "working"],
    before = process.cpuUsage();
  for (let i = 0; i < 100; i++) {
    w.router.setHomeSessions([session(3, "claude:coord", "Coordinator", states[i % 2]), HOME[1]]);
    await settle(1);
  }
  const { user, system } = process.cpuUsage(before);
  // 100 changes come in ten seconds at most, in which Corgi allows a second.
  assert.ok((user + system) / 1000 < 700, `${(user + system) / 1000} ms`);
});

// Story 3

test("a machine sees the sessions elsewhere, and only what it may see", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.clock.advance(3000);
  const last = machine => w.sent[machine].findLast(f => f.t === "directory").sessions;
  assert.deepEqual(last("tower"), [
    { machine: "mini", pane: 3, name: "Coordinator", state: "idle" },
    { machine: "mini", pane: 4, name: "Other", state: "idle" },
    { machine: "laptop", pane: 21, name: "Kernel build", state: "idle" },
  ]);
  assert.ok(last("laptop").every(s => s.machine !== "laptop"));
  w.router.setMachines(["tower"]);
  await w.clock.advance(3000);
  assert.ok(last("tower").every(s => s.machine === "mini"));
});

test("a session without a conversation is listed as unreachable, and says why", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", { machine: "laptop", conversation: "claude:first", name: "" });
  w.connect("laptop", [{ pane: 14, conversation: "", name: "", state: "idle" }]);
  await w.clock.advance(20_000);
  const { sessions } = w.sent.tower.findLast(f => f.t === "directory");
  assert.deepEqual(sessions.at(-1), { machine: "laptop", pane: 14, name: "", state: "unreachable" });
  const id = await w.send("tower:12", "laptop:14");
  assert.equal(w.state("tower", id).state, "waiting");
  assert.match(w.state("tower", id).reason, /does not know the conversation in pane 14/);
  assert.deepEqual(w.router.questions(), []);
  w.connect("laptop", [session(14, "claude:first")]);
  await settle();
  assert.equal(w.state("tower", id).state, "delivered");
});

test("the list is sent at most every two seconds", async t => {
  const w = await world(t);
  await w.clock.advance(3000);
  const count = () => w.sent.tower.filter(f => f.t === "directory").length;
  const before = count();
  for (let i = 0; i < 100; i++) {
    w.router.setHomeSessions([session(3, "claude:coord", "Coordinator", ["idle", "working"][i % 2])]);
    await w.clock.advance(100);
  }
  assert.ok(count() - before <= 2, String(count() - before));
  await w.clock.advance(15_000);
  const states = count();
  for (let i = 0; i < 20; i++) {
    w.router.setHomeSessions([session(3, "claude:coord", `Name ${i}`)]);
    await w.clock.advance(100);
  }
  assert.ok(count() - states <= 2, String(count() - states));
  await w.clock.advance(3000);
  assert.equal(w.sent.tower.findLast(f => f.t === "directory").sessions[0].name, "Name 19");
});

// Story 4

test("messages expire after seven days", async t => {
  const w = await world(t);
  const id = await w.send("tower:12", "mini:3", "x", { sent: w.clock.now() - 7 * DAY + MINUTE });
  assert.equal(w.state("tower", id).state, "waiting-for-permission");
  await w.clock.advance(2 * MINUTE);
  assert.equal(w.state("tower", id).state, "expired");
  assert.deepEqual(w.router.questions(), []);
});

test("a restart in the middle of a delivery reports unknown and delivers nothing twice", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  w.results.push(new Promise(() => {}));
  const id = await w.send("tower:12", "mini:3");
  const announced = w.last;
  await w.start();
  w.announce("tower", announced);
  await settle();
  assert.equal(w.state("tower", id).state, "unknown");
  assert.equal(w.home.length, 0);
});

test("a message announced twice is delivered once", async t => {
  const w = await world(t);
  await w.allowMachine("tower", COORD);
  const id = await w.send("tower:12", "mini:3");
  w.connect("tower");
  w.announce("tower", w.last);
  await settle();
  assert.equal(w.home.length, 1);
  assert.equal(w.sent.tower.filter(f => f.t === "state" && f.id === id && f.state === "delivered").length, 2);
});

// Story 5

const BUILD = { machine: "laptop", conversation: "codex:build", name: "Kernel build" };

test("between two remote machines, with an answer to those who wrote", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  await w.send("tower:12", "laptop:21", "question");
  assert.equal(w.remote[0].conversation, "codex:build");
  assert.match(w.remote[0].text, /Reply with: ~\/\.local\/bin\/corgi-msg send tower:12 --stdin$/);
  await w.send("laptop:21", "tower:12", "answer");
  assert.equal(w.remote.length, 2);
  await w.send("laptop:21", "tower:13", "somebody else");
  assert.equal(w.remote.length, 2);
  assert.equal(w.router.questions().length, 1);
});

test("whoever may have got a message may answer it", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.remoteResults.push("DeliveryUnknown");
  assert.equal(w.state("tower", await w.send("tower:12", "laptop:21")).state, "unknown");
  await w.send("laptop:21", "tower:12", "answer");
  assert.equal(w.remote.length, 1);
});

test("a machine cannot make the list too long for the others", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  w.connect("tower", Array.from({ length: 461 }, (_, i) => session(i + 1, `claude:${i}`, "😀".repeat(60))));
  await w.clock.advance(20_000);
  const { sessions } = w.sent.laptop.findLast(f => f.t === "directory");
  assert.ok(Buffer.byteLength(JSON.stringify(sessions)) <= 100 * 1024);
  assert.ok(sessions.filter(s => s.machine === "tower").length <= 100);
  assert.equal(sessions.filter(s => s.machine === "mini").length, 2);
});

test("a machine that never says how a delivery ended leaves it unknown", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.remoteResults.push("never");
  const id = await w.send("tower:12", "laptop:21", "one");
  await w.send("tower:12", "laptop:21", "two");
  assert.equal(w.remote.length, 0);
  await w.clock.advance(2 * MINUTE);
  assert.equal(w.state("tower", id).state, "unknown");
  assert.deepEqual(w.remote.map(m => /> (\w+)/.exec(m.text)[1]), ["two"]);
});

test("a delivery that could not be sent is tried again", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.offline.add("laptop");
  const id = await w.send("tower:12", "laptop:21");
  assert.equal(w.state("tower", id).state, "waiting");
  w.offline.clear();
  await w.clock.advance(2 * MINUTE);
  assert.equal(w.state("tower", id).state, "delivered");
});

test("the daily clean-up keeps contacts as long as their permission", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  await w.send("tower:12", "laptop:21");
  w.router.compact();
  await w.send("laptop:21", "tower:12", "answer");
  assert.equal(w.remote.length, 2);
  await w.router.revoke(w.router.permissions()[0].id);
  w.router.compact();
  assert.ok(!w.journal.hasContact("tower", "claude:run", "laptop/codex:build"));
});

test("a connection lost during a delivery leaves the outcome unknown", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.remoteResults.push("never");
  const id = await w.send("tower:12", "laptop:21");
  w.router.disconnected("laptop");
  await settle();
  assert.equal(w.state("tower", id).state, "unknown");
  w.connect("laptop");
  await w.clock.advance(10 * MINUTE);
  assert.equal(w.remote.length, 0);
});

test("a target machine that is away makes the message wait", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.offline.add("laptop");
  w.router.disconnected("laptop");
  const id = await w.send("tower:12", "laptop:21");
  await w.clock.advance(30 * MINUTE);
  assert.equal(w.state("tower", id).state, "waiting");
  w.router.receive("laptop", { t: "hello", version: 1 });
  w.router.receive("laptop", { t: "sessions", corgi: false, sessions: [] });
  await w.clock.advance(30 * MINUTE);
  assert.equal(w.state("tower", id).state, "waiting");
  assert.match(w.router.notes("laptop").join(), /Corgi/);
  w.connect("laptop");
  await settle();
  assert.equal(w.state("tower", id).state, "delivered");
});

test("Corgi stopping on the target machine during a delivery fails nothing", async t => {
  const w = await world(t, { machines: { tower: TOWER, laptop: LAPTOP } });
  await w.allowMachine("tower", BUILD);
  w.remoteResults.push("never");
  const id = await w.send("tower:12", "laptop:21");
  w.router.receive("laptop", { t: "sessions", corgi: false, sessions: [] });
  w.router.receive("laptop", { t: "result", id, ok: false, error: "AgentNotRunning" });
  await settle();
  assert.equal(w.state("tower", id).state, "waiting");
  w.connect("laptop");
  await w.clock.advance(2 * MINUTE);
  assert.equal(w.state("tower", id).state, "delivered");
});

test("a target machine that is not enabled fails", async t => {
  const w = await world(t);
  assert.match(w.state("tower", await w.send("tower:12", "laptop:21")).reason, /laptop/);
  assert.equal(w.state("tower", await w.send("tower:12", "tower:13")).state, "failed");
});
