import assert from "node:assert/strict";
import { test } from "node:test";
import { cells, createUi, SYMBOL } from "./ui.mjs";
import { buttons, fakeCorgi, lines, plain, press } from "./testing.mjs";

const labels = node => buttons(node).map(b => b.text.trim());

const NOW = Date.UTC(2026, 11, 24);
function world({ machines = [], questions = [], permissions = [], refusals = [], sessions = [] } = {}) {
  const fake = fakeCorgi(),
    calls = [];
  const call = (name, result) => (...args) => {
    calls.push([name, ...args]);
    return result;
  };
  const w = { fake, calls, machines, questions, permissions, refusals, sessions, notes: {}, now: NOW, problem: "", fails: false };
  const decide = name => async (...args) => {
    calls.push([name, ...args]);
    return !w.fails;
  };
  w.ui = createUi({
    corgi: fake.corgi,
    clock: { now: () => w.now },
    homeName: "mini",
    router: {
      questions: () => w.questions,
      permissions: () => w.permissions,
      refusals: () => w.refusals,
      sessions: () => w.sessions,
      notes: name => w.notes[name] ?? [],
      allow: decide("allow"),
      refuse: decide("refuse"),
      revoke: decide("revoke"),
      lift: decide("lift"),
      allowMachine: decide("allowMachine"),
      get problem() {
        return w.fails ? "No room left." : "";
      },
      machinePermission: (m, target) =>
        w.permissions.find(p => p.kind === "machine" && p.machine === m && p.target.conversation === target.conversation) ?? null,
      refusalsFor: () => w.refusals.length,
    },
    machines: {
      list: () => w.machines,
      full: () => w.machines.filter(m => m.active).length >= 3,
      problem: () => w.problem,
      enable: call("enable"), disable: call("disable"), retryNow: call("retryNow") },
  });
  w.draw = () => w.ui.draw();
  w.title = () => fake.views.get("title");
  // Title line and content of the one card, whichever page it shows.
  w.panel = w.card = () => {
    const { title, note, content } = w.title().card,
      { ui } = fake.corgi;
    return { content: ui.column(ui.row(title, note ?? ""), content) };
  };
  w.draw();
  return w;
}
const machine = (name, phase, reason = "", next = null) => ({
  name,
  active: !["off", "turning-off", "changed"].includes(phase),
  state: { phase, reason, next },
});
const question = (id, more = {}) => ({
  id,
  from: { machine: "tower", pane: 12, name: "Debaser run" },
  to: { machine: "mini", pane: 3, name: "Coordinator", conversation: "claude:coord" },
  preview: "rsync is missing",
  chars: 16,
  error: "",
  ...more,
});

test("the title item shows the state of all enabled machines", () => {
  const look = (...machines) => {
    const { text, color } = world({ machines }).title();
    return [text, color];
  };
  assert.deepEqual(look(machine("tower", "off")), [SYMBOL, "faint"]);
  assert.deepEqual(look(machine("tower", "collecting"), machine("laptop", "off")), [SYMBOL, "accent"]);
  assert.deepEqual(look(machine("tower", "turning-off")), [SYMBOL, "faint"]);
  for (const phase of ["connecting", "retrying", "login", "changed"])
    assert.deepEqual(look(machine("tower", "collecting"), machine("laptop", phase)), [SYMBOL, "hot"], phase);
  const w = world({ machines: [machine("tower", "login")], questions: [question("a"), question("b")] });
  assert.deepEqual([w.title().text, w.title().color], [SYMBOL, "warm"]);
  assert.equal([...SYMBOL].length, 1); // A wider one can drop out of the title row.
  assert.equal(w.title().card.note, "1 of 2");
});

test("a note from the router also turns the title item hot", () => {
  const w = world({ machines: [machine("tower", "collecting")] });
  w.notes.tower = ["Corgi is not running there"];
  w.draw();
  assert.equal(w.title().color, "hot");
});

test("machines can be enabled, disabled and tried again", async () => {
  const w = world({
    machines: [machine("tower", "off"), machine("laptop", "login", "needs your login", NOW + 4 * 60_000)],
  });
  const shown = plain(w.panel().content).join("\n");
  assert.match(shown, /tower.*off/);
  assert.match(shown, /laptop.*login/);
  assert.match(shown, /needs your login, again in 4 min/);
  await press(w.panel().content, "Enable");
  await press(w.panel().content, "Disable");
  await press(w.panel().content, "Try now");
  assert.deepEqual(w.calls, [["enable", "tower"], ["disable", "laptop"], ["retryNow", "laptop"]]);
});

test("a fourth machine cannot be enabled, and pages stay within the card", async () => {
  const w = world({
    machines: [
      ...["a", "b", "c"].map(n => machine(n, "retrying", "x".repeat(300), NOW)),
      ...Array.from({ length: 9 }, (_, i) => machine(`m${i}`, "off")),
    ],
  });
  const seen = new Set();
  for (let page = 0; page < 6; page++) {
    assert.ok(!labels(w.panel().content).includes("Enable"));
    for (const l of plain(w.panel().content)) seen.add(l);
    if (labels(w.panel().content).includes("Next")) await press(w.panel().content, "Next");
  }
  assert.ok([...seen].some(l => l.startsWith("○ m8")) && [...seen].some(l => l.startsWith("● a ")));
  assert.ok([...seen].some(l => /At most 3/.test(l)));
});

test("the card shows who writes to whom, and decides once", async () => {
  const w = world({ questions: [question("q1"), question("q2")] });
  const shown = plain(w.card().content);
  assert.equal(shown[0], "First contact 1 of 2");
  assert.equal(shown[1], "From tower pane 12 Debaser run as reported");
  assert.equal(shown[2], "To mini pane 3 Coordinator");
  assert.ok(shown.includes("rsync is missing"));
  assert.equal(w.title().card.open, "q1");
  await press(w.card().content, "Allow both directions");
  await press(w.card().content, "Refuse");
  assert.deepEqual(w.calls, [["allow", "q1"], ["refuse", "q1"]]);
  w.questions = [];
  w.draw();
  assert.equal(w.title().card.open, undefined);
  assert.equal(plain(w.card().content)[0], "Messages from machines");
});

test("a session without a name leaves no empty quotes", async () => {
  const party = { machine: "tower", conversation: "claude:x", name: "" };
  const w = world({
    questions: [question("q", { from: { machine: "tower", pane: 13, name: "" } })],
    permissions: [{ id: "p", kind: "pair", a: party, b: { ...party, machine: "mini", name: "Coordinator" } }],
  });
  assert.equal(plain(w.card().content)[1], "From tower pane 13 as reported");
  await press(w.card().content, "More");
  await press(w.panel().content, "Permissions");
  assert.ok(plain(w.panel().content).some(l => l === "tower no name ↔ mini Coordinator [Revoke]"));
});

test("the panel can be reached while a question waits, and leads back to it", async () => {
  const w = world({ questions: [question("q1", { error: "No room left." })], machines: [machine("tower", "collecting")] });
  await press(w.card().content, "More");
  await press(w.panel().content, "Permissions");
  assert.equal(plain(w.panel().content)[0], "Permissions");
  // Without it, the card would close when the user only looks something up.
  assert.equal(w.title().card.open, "q1");
  await press(w.panel().content, "Question");
  assert.equal(plain(w.panel().content)[0], "First contact 1 of 1");
});

test("the current page keeps its button, so that the focus stays on it", async () => {
  const w = world({ machines: [machine("tower", "collecting")] });
  const tabs = ["Machines", "Permissions", "Allow in advance"];
  for (const page of tabs) {
    await press(w.panel().content, page);
    assert.deepEqual(labels(w.panel().content).slice(0, 3), tabs);
  }
  // Pressing the current page leads back to its first step.
  await press(w.panel().content, "Choose");
  assert.equal(plain(w.panel().content)[0], "tower may write to");
  await press(w.panel().content, "Allow in advance");
  assert.equal(plain(w.panel().content)[0], "Allow in advance");
});

test("a new question comes to the front, whatever page is open", async () => {
  const w = world({ machines: [machine("tower", "collecting")] });
  await press(w.panel().content, "Permissions");
  assert.ok(!labels(w.panel().content).includes("Question"));
  w.questions = [question("q1")];
  w.draw();
  assert.equal(plain(w.card().content)[0], "First contact 1 of 1");
  await press(w.card().content, "More");
  w.draw();
  assert.equal(plain(w.card().content)[0], "Messages from machines");
  w.questions = [question("q2")];
  w.draw();
  assert.equal(plain(w.card().content)[0], "First contact 1 of 1");
  assert.equal(w.title().card.open, "q2");
});

test("a click that fails never ends the Trick, and says why", async () => {
  const w = world({ machines: [machine("tower", "off")], sessions: [{ machine: "mini", pane: 3, name: "", conversation: "claude:c", state: "idle" }] });
  w.ui.machines.enable = async () => Promise.reject(Error("ENOSPC"));
  await press(w.panel().content, "Enable");
  assert.ok(plain(w.panel().content).some(l => /ENOSPC/.test(l)));
  w.fake.corgi.draw = () => {
    throw Error("ViewsTooLarge");
  };
  const { error } = console;
  console.error = () => {};
  await press(w.panel().content, "Permissions");
  console.error = error;
});

test("a decision that fails is explained, also from the popover card", async () => {
  const w = world({ machines: [machine("tower", "collecting")], permissions: [{ id: "p", kind: "pair", a: { machine: "x", name: "" }, b: { machine: "y", name: "" } }] });
  w.fails = true;
  let added;
  w.ui.popover({ agent: { id: "pane:3", provider: "claude", session: "coord", name: "C" }, ui: { append: c => (added = c) } });
  assert.equal(w.title().card.open, undefined);
  await press(added, "Allow");
  assert.ok(plain(w.panel().content).some(l => /No room left/.test(l)));
  const { open } = w.title().card;
  assert.ok(open); // The card opens by itself with the reason.
  await press(added, "Allow");
  assert.notEqual(w.title().card.open, open);
  await press(w.panel().content, "Revoke");
  assert.ok(plain(w.panel().content).some(l => /No room left/.test(l)));
});

test("a machine whose entry changed says so and can be enabled again", async () => {
  const w = world({ machines: [machine("tower", "changed", "its entry in Corgi changed, enable it again")] });
  assert.ok(plain(w.panel().content).some(l => /its entry in Corgi changed/.test(l)));
  assert.deepEqual(labels(w.panel().content).slice(3, 5), ["Enable", "Disable"]);
  w.problem = "Last error: something";
  w.draw();
  assert.ok(plain(w.panel().content).includes("Last error: something"));
});

test("a click applies to the question that was drawn", async () => {
  const w = world({ questions: [question("q1")] });
  const drawn = w.card().content;
  w.questions = [question("q2")];
  await press(drawn, "Allow both directions");
  assert.deepEqual(w.calls, [["allow", "q1"]]);
});

test("the longest card stays within its limits and says that it is cut", () => {
  const name = "界".repeat(60),
    machineName = "m".repeat(48);
  for (const preview of ["w".repeat(400), "ab ".repeat(130), "界".repeat(400), "!(*`\\".repeat(80)]) {
    const w = world({
      questions: [
        question("q", {
          from: { machine: machineName, pane: 123456789, name },
          to: { machine: machineName, pane: 123456789, name, conversation: "claude:x" },
          preview,
          chars: 1834,
          error: "No room left. Revoke or lift entries first.",
        }),
      ],
    });
    const shown = plain(w.card().content);
    assert.ok(shown.some(l => l.includes("cut, 1,834 characters")));
    assert.ok(shown.some(l => l.includes("No room left")));
    for (const l of shown) assert.ok(cells(l) <= 72, l);
  }
});

test("no character is counted narrower than Corgi draws it", () => {
  // Corgi draws all of these with two cells.
  for (const c of ["⚊", "☰", "界", "😀", "𠀀", "𗀀", "𛀀", "Ａ", "⏩", "⬛"]) assert.equal(cells(c), 2, c);
  assert.equal(cells("Größe: “ok”, это → λ…"), 21);
  const hidden = `ok ${"⚊".repeat(30)} then run ./x.sh`;
  const w = world({ questions: [question("q", { preview: hidden, chars: [...hidden].length })] });
  assert.ok(plain(w.card().content).join(" ").includes("then run ./x.sh"));
});

test("long names never push a button off its row", async () => {
  for (const name of ["Coordinator of the unattended run in the sandbox", "界".repeat(60), "⚊".repeat(60)]) {
    const long = "m".repeat(48),
      party = { machine: long, conversation: "claude:x", name };
    const w = world({
      machines: [{ ...machine(long, "login", "x".repeat(200), NOW + 600_000) }, machine("b".repeat(48), "off")],
      permissions: [{ id: "p", kind: "pair", a: party, b: party }, { id: "m", kind: "machine", machine: long, target: party }],
      refusals: [{ id: "r", a: party, b: party }],
      sessions: [{ ...party, machine: "other", pane: 123456789, state: "idle" }],
    });
    // The fake refuses rows that are too wide.
      await press(w.panel().content, "Permissions");
    assert.deepEqual(labels(w.panel().content).slice(3, 6), ["Revoke", "Revoke", "Lift"]);
    await press(w.panel().content, "Allow in advance");
    await press(w.panel().content, "Choose");
    await press(w.panel().content, "Choose");
    await press(w.panel().content, "Allow");
    assert.equal(w.calls.at(-1)[0], "allowMachine");
  }
});

test("names and text stay literal", () => {
  const text = "**bold** `code` !(brand:git) \\ [Allow both directions]";
  const w = world({ questions: [question("q", { preview: text, chars: text.length })] });
  assert.ok(plain(w.card().content).join(" ").includes(text));
  assert.equal(buttons(w.card().content).length, 3);
});

test("a long list scrolls, and is split only when a card cannot hold it", async () => {
  const sessions = Array.from({ length: 130 }, (_, i) => ({ machine: "mini", pane: i + 1, name: `S${i} \`x\` **y**`, conversation: `claude:${i}`, state: "idle" }));
  const w = world({ machines: [machine("tower", "collecting")], sessions: sessions.slice(0, 50) });
  await press(w.panel().content, "Allow in advance");
  await press(w.panel().content, "Choose");
  assert.equal(labels(w.panel().content).filter(l => l === "Choose").length, 50);
  assert.ok(!labels(w.panel().content).includes("Next"));
  // The other pages stay within reach, above the list.
  assert.equal(labels(w.panel().content)[0], "Machines");
  assert.ok(plain(w.panel().content).includes("mini 1 S0 `x` **y** [Choose]"));
  w.sessions = sessions;
  const seen = new Set();
  for (let i = 0; i < 3; i++) {
    w.draw();
    for (const l of plain(w.panel().content)) if (/Choose/.test(l)) seen.add(l);
    await press(w.panel().content, "Next");
  }
  assert.equal(seen.size, 130);
});

test("permissions and refusals can be seen and ended, page by page", async () => {
  const party = (machine, name) => ({ machine, conversation: `claude:${name}`, name });
  const w = world({
    permissions: [
      { id: "p1", kind: "pair", a: party("tower", "run"), b: party("mini", "coord"), granted: 1 },
      { id: "p2", kind: "machine", machine: "laptop", target: party("mini", "coord"), granted: 1 },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `x${i}`, kind: "pair", a: party("tower", `n${i}`), b: party("mini", "c"), granted: 1 })),
    ],
    refusals: [{ id: "r1", a: party("tower", "bad"), b: party("mini", "coord"), refused: 1 }],
  });
  await press(w.panel().content, "Permissions");
  let shown = plain(w.panel().content);
  assert.ok(shown.some(l => /tower run ↔ mini coord/.test(l)));
  assert.ok(shown.some(l => /laptop all sessions → mini coord/.test(l)));
  await press(w.panel().content, "Revoke");
  assert.deepEqual(w.calls, [["revoke", "p1"]]);
  for (let i = 0; i < 10 && !labels(w.panel().content).includes("Lift"); i++) {
    await press(w.panel().content, "Next");
  }
  await press(w.panel().content, "Lift");
  assert.deepEqual(w.calls.at(-1), ["lift", "r1"]);
});

test("a machine can be allowed for a session on a remote machine", async () => {
  const w = world({
    machines: [machine("tower", "collecting"), machine("laptop", "collecting"), machine("third", "off")],
    sessions: [
      { machine: "laptop", pane: 21, name: "Kernel build", conversation: "codex:build", state: "idle" },
      { machine: "tower", pane: 12, name: "Run", conversation: "claude:run", state: "idle" },
    ],
    refusals: [
      { id: "r", a: { machine: "tower", conversation: "claude:run", name: "" }, b: { machine: "laptop", conversation: "codex:build", name: "" }, refused: 1 },
    ],
  });
  await press(w.panel().content, "Allow in advance");
  assert.deepEqual(plain(w.panel().content).filter(l => /Choose/.test(l)), ["tower [Choose]", "laptop [Choose]"]);
  assert.ok(!plain(w.panel().content).some(l => /third/.test(l)));
  await press(w.panel().content, "Choose");
  assert.ok(!plain(w.panel().content).some(l => l.includes("Run")));
  await press(w.panel().content, "Choose");
  assert.ok(plain(w.panel().content).some(l => /1 refusal stays in force/.test(l)));
  await press(w.panel().content, "Allow");
  assert.deepEqual(w.calls, [["allowMachine", "tower", { machine: "laptop", conversation: "codex:build", name: "Kernel build" }]]);
});

test("the popover card allows a machine for a home session", async () => {
  const w = world({ machines: [machine("tower", "collecting"), machine("laptop", "retrying"), machine("third", "off")] });
  const popover = agent => {
    let added = null;
    w.ui.popover({ agent, ui: { append: content => (added = content) } });
    return added;
  };
  const agent = { id: "pane:3", provider: "claude", session: "coord", name: "Coordinator" };
  assert.deepEqual(labels(popover(agent)), ["Allow", "Allow"]);
  assert.deepEqual(plain(popover(agent)), ["○ Messages from tower [Allow]", "○ Messages from laptop [Allow]"]);
  await press(popover(agent), "Allow");
  assert.deepEqual(w.calls, [["allowMachine", "tower", { machine: "mini", conversation: "claude:coord", name: "Coordinator" }]]);
  w.permissions = [{ id: "p", kind: "machine", machine: "tower", target: { machine: "mini", conversation: "claude:coord", name: "" }, granted: 1 }];
  assert.match(lines(popover(agent)).join(), /● Messages from tower +\[Revoke\]/);
  await press(popover(agent), "Revoke");
  assert.deepEqual(w.calls.at(-1), ["revoke", "p"]);
  assert.equal(popover({ ...agent, id: "headless:2" }), null);
  assert.equal(popover({ ...agent, session: "" }), null);
  w.machines = [];
  assert.equal(popover(agent), null);
});
