// The whole Trick with real `corgi-msg` processes, but without SSH and Corgi.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { start } from "./main.mjs";
import { buttons, fakeCorgi, lines, machine, press, realClock, until } from "./testing.mjs";

const agent = (pane, session, name, state = "idle") => ({ id: `pane:${pane}`, provider: "claude", session, name, state });
const HOME = [agent(3, "coord", "Coordinator"), agent(4, "other", "Other"), { ...agent(5, "x", "Chat"), id: "headless:5" }];

// A home machine with Corgi's list of machines, and one process per machine.
async function home(t, remotes, { host = "Mini.local", clock = realClock } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "home-")),
    file = join(folder, "corgi", "remote", "machines.json"),
    fake = fakeCorgi();
  mkdirSync(join(folder, "corgi", "remote"), { recursive: true });
  const profiles = Object.entries(remotes).map(([name, r]) => ({ ...r.profile, name, target: name }));
  writeFileSync(file, JSON.stringify({ version: 1, machines: profiles }));
  const h = { folder, file, profiles, fake, children: [], blocked: new Set() };
  h.start = async () => {
    const run = argv => {
      const name = argv.at(-2),
        child = h.blocked.has(name) ? remotes[name].spawn(["exit 255"]) : remotes[name].spawn(argv);
      h.children.push(child);
      return child;
    };
    h.handlers = new Map();
    const on = (event, fn) => h.handlers.set(event, fn);
    h.trick = await start(on, fake.corgi, { env: { XDG_STATE_HOME: folder, CORGI_SOCKET: "/s" }, state: join(folder, "msg"), run, host, clock });
    h.handlers.get("snapshot")({ agents: HOME });
  };
  h.enable = async name => {
    await h.trick.machines.enable(name);
    await until(() => h.trick.router.sessions().some(s => s.machine === name), 10000, `${name} connected`);
    // Only then does corgi-msg accept messages there.
    await until(() => config(remotes[name]).enabled, 10000, `${name} enabled`);
  };
  h.panel = () => fake.views.get("title").card.content;
  h.asks = () => fake.views.get("title").card.title === "First contact" && fake.views.get("title").card;
  await h.start();
  t.after(() => {
    h.trick.stop();
    rmSync(folder, { recursive: true, force: true });
  });
  return h;
}
function config(there) {
  const file = join(there.state, "config.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
async function send(there, address, text, pane) {
  const result = await there.run(["send", address, "--stdin", "--json"], text, pane);
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out).id;
}
async function state(there, id) {
  const { messages } = JSON.parse((await there.run(["status", "--json"])).out);
  return messages.find(m => m.id === id)?.state;
}
function remote(t, sessions) {
  const there = machine(sessions);
  t.after(() => there.remove());
  return there;
}
const run12 = { pane: 12, conversation: "claude:run", name: "Debaser run", state: "idle" };
const COORD = { machine: "mini", conversation: "claude:coord", name: "Coordinator" };

test("nothing is connected until the user enables a machine in the panel", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await new Promise(done => setTimeout(done, 300));
  assert.equal(h.children.length, 0);
  await press(h.panel(), "Enable");
  await until(() => lines(h.panel()).some(l => /tower +connected/.test(l)));
  assert.deepEqual(JSON.parse(readFileSync(join(h.folder, "msg", "home.json"), "utf8")), { name: "mini", machines: ["tower"] });
});

test("from corgi-msg send to the session, and nothing stays behind", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  const text = `Is "rsync" needed? $(id)\n\nLine 3`;
  const id = await send(tower, "mini:3", text);
  await until(() => h.fake.sent.length, 10000, "delivery");
  assert.equal(h.fake.sent[0].agent, "pane:3");
  assert.ok(h.fake.sent[0].text.includes('> Is "rsync" needed? $(id)\n> \n> Line 3\nReply with: corgi --machine tower message claude:run --stdin'));
  // Looked at directly: the commands would tidy up themselves.
  await until(() => existsSync(join(tower.state, "status", `${id}.json`)) && readFileSync(join(tower.state, "status", `${id}.json`), "utf8").includes('"delivered"'));
  await until(() => !readdirSync(join(tower.state, "outbox")).length);
  assert.deepEqual(readdirSync(join(tower.state, "outbox")), []);
  for (const folder of [tower.state, join(h.folder, "msg")])
    for (const file of readdirSync(folder, { recursive: true, withFileTypes: true }))
      if (file.isFile()) assert.ok(!readFileSync(join(file.parentPath, file.name), "utf8").includes("rsync"), file.name);
});

test("a remote session finds home sessions by name, without headless ones", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  const { out } = await until(async () => {
    const r = await tower.run(["list"]);
    return /Coordinator/.test(r.out) && r;
  });
  assert.match(out, /mini:3 +idle +"Coordinator"/);
  assert.ok(!/Chat|claude:/.test(out));
});

test("between two remote machines, asked once on the card", async t => {
  const tower = remote(t, [run12]),
    laptop = remote(t, [{ pane: 21, conversation: "codex:build", name: "Kernel build", state: "idle" }]),
    h = await home(t, { tower, laptop });
  await h.enable("tower");
  await h.enable("laptop");
  await send(tower, "laptop:21", "question");
  const card = await until(() => h.asks());
  assert.deepEqual(laptop.messages(), []);
  await press(card.content, "Allow both directions");
  await until(() => laptop.messages().length);
  assert.match(laptop.messages()[0].text, /Reply with: ~\/\.local\/bin\/corgi-msg send tower:12 --stdin$/);
  await send(laptop, "tower:12", "answer", "21");
  await until(() => tower.messages().length);
  assert.match(tower.messages()[0].text, /another machine: laptop, pane 21/);
});

test("a message sent while nobody collects arrives after the next start", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  h.trick.stop();
  await send(tower, "mini:3", "later");
  await h.start();
  await until(() => h.fake.sent.length);
  assert.match(h.fake.sent[0].text, /> later/);
});

test("what Corgi answers decides about the outcome", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  h.fake.errors.push("DeliveryUnknown");
  const unknown = await send(tower, "mini:3", "perhaps");
  await until(async () => (await state(tower, unknown)) === "unknown");
  h.fake.errors.push("AgentBlocked");
  const waits = await send(tower, "mini:3", "later");
  await until(() => !h.fake.errors.length);
  assert.equal(await state(tower, waits), "waiting");
  assert.deepEqual(h.fake.sent, []);
  await new Promise(done => setTimeout(done, 2100));
  h.handlers.get("snapshot")({ agents: [agent(3, "coord", "Coordinator", "working"), HOME[1]] });
  await until(() => h.fake.sent.length);
  await until(async () => (await state(tower, waits)) === "delivered");
  assert.equal(h.fake.sent.length, 1);
});

test("a disabled machine gets nothing delivered and knows that messaging is off", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  const id = await send(tower, "mini:3", "waits");
  await until(() => h.asks());
  await h.trick.machines.disable("tower");
  await until(() => config(tower).enabled === false);
  await until(() => !h.asks());
  const status = await tower.run(["status"]);
  assert.match(status.out, new RegExp(`${id}.*waiting`));
  assert.match(status.out, /Messaging is off/);
  assert.deepEqual(h.fake.sent, []);
  // It still waits when the user turns messaging on again.
  await until(() => h.fake.saved.get("machines") === "{}");
  await h.enable("tower");
  await until(() => h.asks());
});

test("an error in a drawing stops neither timers nor messages", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  const { draw } = h.fake.corgi;
  h.fake.corgi.draw = () => {
    throw Error("ViewsTooLarge");
  };
  const { error } = console;
  console.error = () => {};
  t.after(() => (console.error = error));
  await send(tower, "mini:3", "arrives");
  await until(() => h.fake.sent.length);
  h.fake.corgi.draw = draw;
  h.handlers.get("snapshot")({ agents: [HOME[0]] });
  await until(() => h.fake.views.get("title").color === "hot" || h.trick.machines.problem());
  assert.match(h.trick.machines.problem(), /ViewsTooLarge/);
});

test("at most three machines, and a popover button for each", async t => {
  const names = ["a", "b", "c", "d"],
    remotes = Object.fromEntries(names.map(n => [n, remote(t, [run12])])),
    h = await home(t, remotes);
  await Promise.all(["a", "b", "c"].map(n => h.enable(n)));
  await h.trick.machines.enable("d");
  assert.deepEqual(h.trick.machines.list().map(m => m.active), [true, true, true, false]);
  assert.equal(h.children.length, 3);
  let added;
  h.handlers.get("ui:agent.popover")({ agent: HOME[0], ui: { append: content => (added = content) } });
  await buttons(added)[1].press();
  assert.equal(h.trick.router.permissions()[0].machine, "b");
});

for (const [field, value] of [["target", "other"], ["socket", "/other"]])
  test(`a machine with another ${field} in Corgi is not used`, async t => {
    const tower = remote(t, [run12]),
      h = await home(t, { tower });
    await h.enable("tower");
    h.trick.stop();
    writeFileSync(h.file, JSON.stringify({ version: 1, machines: [{ ...h.profiles[0], [field]: value }] }));
    const before = h.children.length;
    await h.start();
    await new Promise(done => setTimeout(done, 200));
    assert.equal(h.children.length, before);
    assert.equal(h.trick.machines.list()[0].state.phase, "changed");
  });

test("a machine whose entry in Corgi now means another one is not used", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  h.trick.stop();
  writeFileSync(h.file, JSON.stringify({ version: 1, machines: [{ ...h.profiles[0], home: "/elsewhere" }] }));
  const before = h.children.length;
  await h.start();
  await new Promise(done => setTimeout(done, 300));
  assert.equal(h.children.length, before);
  assert.equal(h.trick.machines.list()[0].active, false);
  assert.match(h.trick.machines.list()[0].state.reason, /entry in Corgi changed/);
  assert.equal(h.fake.views.get("title").color, "hot");
  await h.enable("tower");
  assert.equal(h.trick.machines.list()[0].active, true);
});

test("turning off a machine that is away is remembered over a restart", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  h.blocked.add("tower");
  h.children.at(-1).kill("SIGKILL");
  await until(() => h.trick.machines.list()[0].state.phase === "retrying");
  await h.trick.machines.disable("tower");
  assert.equal(h.trick.machines.list()[0].state.phase, "turning-off");
  h.trick.stop();
  h.blocked.clear();
  await until(() => JSON.parse(h.fake.saved.get("machines")).tower?.off_pending ?? true);
  await h.start();
  await until(() => JSON.parse(readFileSync(join(tower.state, "config.json"), "utf8")).enabled === false, 10000, "off");
  await until(() => h.fake.saved.get("machines") === "{}");
  assert.equal(h.trick.machines.list()[0].active, false);
  assert.equal((await tower.run(["send", "mini:3", "--stdin"], "x")).code, 6);
});

test("a removed machine that could not be told gives its place back", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  h.blocked.add("tower");
  h.children.at(-1).kill("SIGKILL");
  await until(() => h.trick.machines.list()[0].state.phase === "retrying");
  await h.trick.machines.disable("tower");
  h.trick.stop();
  writeFileSync(h.file, JSON.stringify({ version: 1, machines: [] }));
  // A failed save must not become an unhandled rejection, which ends a Trick.
  const { set } = h.fake.corgi,
    { error } = console,
    logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  t.after(() => (console.error = error));
  h.fake.corgi.set = async () => Promise.reject(Error("ENOSPC"));
  await h.start();
  await until(() => logged.some(l => /ENOSPC/.test(l)));
  h.trick.stop();
  h.fake.corgi.set = set;
  await h.start();
  await until(() => h.fake.saved.get("machines") === "{}");
  assert.deepEqual(h.trick.machines.list(), []);
});

test("a full disk at the start stops neither the Trick nor the user interface", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  h.trick.stop();
  const folders = [join(h.folder, "msg"), join(h.folder, "msg", "home"), ...readdirSync(join(h.folder, "msg", "home")).map(n => join(h.folder, "msg", "home", n))];
  for (const folder of folders) chmodSync(folder, 0o500);
  t.after(() => folders.forEach(folder => existsSync(folder) && chmodSync(folder, 0o700)));
  const journal = join(folders.at(-1), "journal.jsonl");
  chmodSync(journal, 0o400);
  try {
    await h.start();
    await until(() => h.trick.machines.list()[0].state.phase === "collecting");
    await until(() => h.trick.router.notes("tower").some(n => /journal/.test(n)));
    await until(() => h.fake.views.get("title").color === "hot");
  } finally {
    for (const folder of folders) chmodSync(folder, 0o700);
    chmodSync(journal, 0o600);
  }
});

test("a setting that cannot be saved changes nothing", async t => {
  const tower = remote(t, [run12]),
    h = await home(t, { tower });
  const { set } = h.fake.corgi;
  h.fake.corgi.set = async () => Promise.reject(Error("ENOSPC"));
  await press(h.panel(), "Enable");
  assert.equal(h.children.length, 0);
  assert.equal(h.trick.machines.list()[0].active, false);
  assert.ok(lines(h.panel()).some(l => /ENOSPC/.test(l)));
  h.fake.corgi.set = set;
  await press(h.panel(), "Enable");
  assert.equal(h.trick.machines.list()[0].active, true);
});

test("the home machine's name never equals a registered machine", async t => {
  const h = await home(t, { mini: remote(t, []) });
  assert.equal(JSON.parse(h.fake.saved.get("home_name")), "mini-home");
});

test("100 messages, a restart and a lost connection: each arrives once or is unknown, in order", async t => {
  // Time runs 60 times faster here, so the limit of 20 per minute takes seconds.
  const base = Date.now();
  const clock = {
    now: () => base + (Date.now() - base) * 60,
    after(ms, fn) {
      const timer = setTimeout(fn, ms / 60);
      return () => clearTimeout(timer);
    },
  };
  const tower = remote(t, [run12]),
    h = await home(t, { tower }, { clock });
  await h.enable("tower");
  await h.trick.router.allowMachine("tower", COORD);
  const ids = [];
  for (let i = 0; i < 100; i++) {
    ids.push(JSON.parse((await tower.run(["send", "mini:3", "--stdin", "--json"], `number ${i} end`)).out).id);
    if (i === 40) h.children.at(-1).kill("SIGKILL");
    if (i === 70) {
      h.trick.stop();
      await h.start();
    }
  }
  const statuses = await until(
    async () => {
      const { messages } = JSON.parse((await tower.run(["status", "--json"])).out);
      return messages.every(m => ["delivered", "unknown"].includes(m.state)) && messages;
    },
    60000,
    "all outcomes",
  );
  assert.equal(statuses.length, 100);
  const arrived = h.fake.sent.map(m => Number(/> number (\d+) end/.exec(m.text)[1]));
  assert.equal(new Set(arrived).size, arrived.length);
  assert.deepEqual(arrived, [...arrived].sort((a, b) => a - b));
  const state = new Map(statuses.map(m => [m.id, m.state]));
  ids.forEach((id, i) => assert.ok(arrived.includes(i) || state.get(id) === "unknown", `${i} is missing`));
});
