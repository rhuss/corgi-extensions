// The real `corgi-msg serve` as a local process instead of one behind SSH.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { classify, createLink, isPrivate, sshCommand } from "./link.mjs";
import { ManualClock, machine, realClock, until } from "./testing.mjs";

const script = readFileSync(new URL("./corgi-msg", import.meta.url));
const sessions = [{ pane: 12, conversation: "claude:aaa", name: "Debaser run", state: "idle" }];

function connect(t, there, more = {}) {
  const frames = [],
    states = [];
  const link = createLink({
    profile: there.profile,
    script,
    clock: realClock,
    corgiState: "/state/corgi",
    spawn: there.spawn,
    onFrame: frame => {
      frames.push(frame);
      if (frame.t === "hello") link.send({ t: "welcome", version: 1, name: "tower", home: "mini" });
    },
    onState: state => states.push(state),
    ...more,
  });
  t.after(() => link.stop());
  link.start();
  return { link, frames, states };
}
// Everything after the line that names the interpreter.
const body = file => file.toString().split("\n").slice(1).join("\n");
function remote(t, value = sessions) {
  const there = machine(value);
  t.after(() => there.remove());
  return there;
}

test("installs corgi-msg, starts it and loses no byte on the way", async t => {
  const there = remote(t);
  const { link, frames } = connect(t, there);
  await until(() => frames.some(f => f.t === "sessions"), 10000, "sessions");
  assert.equal(link.state.phase, "collecting");
  assert.equal(body(readFileSync(there.command)), body(script));
  assert.equal(statSync(there.command).mode & 0o777, 0o755);
  assert.deepEqual(frames.find(f => f.t === "sessions").sessions, sessions);
});

test("leaves an identical file alone and replaces an older one", async t => {
  const there = remote(t);
  const first = connect(t, there);
  await until(() => first.link.state.phase === "collecting");
  first.link.stop();
  const before = statSync(there.command).ino;
  const again = connect(t, there);
  await until(() => again.link.state.phase === "collecting");
  assert.equal(statSync(there.command).ino, before);
  again.link.stop();
  writeFileSync(there.command, "#!/usr/bin/env python3\n# corgi-extensions/cross-messages: old\n");
  const second = connect(t, there);
  await until(() => second.link.state.phase === "collecting");
  assert.equal(body(readFileSync(there.command)), body(script));
});

test("corgi-msg does not start the python3 of the folder it is used in", async t => {
  const there = remote(t);
  const { link } = connect(t, there);
  await until(() => link.state.phase === "collecting");
  await until(() => existsSync(`${there.state}/config.json`) && /"enabled": true/.test(readFileSync(`${there.state}/config.json`, "utf8")));
  const shims = join(there.home, "shims");
  mkdirSync(shims);
  writeFileSync(join(shims, "python3"), `#!/bin/sh\ntouch "${there.home}/used"\nexit 1\n`, { mode: 0o755 });
  const env = { ...there.env, PATH: `${shims}:${there.env.PATH}`, CORGI_PANE: "12" };
  const { status, stderr } = spawnSync(there.command, ["list"], { env, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.ok(!existsSync(join(there.home, "used")));
});

// On a Mac, /usr/bin/python3 works only with the developer tools.
const system = process.platform !== "darwin" || spawnSync("xcode-select", ["-p"]).status === 0;
test("the system's Python is used before the one on the PATH", { skip: !system }, async t => {
  const there = remote(t),
    shims = join(there.home, "shims");
  mkdirSync(shims);
  // Looks like a Linux machine with a shim that must not be called.
  writeFileSync(join(shims, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  writeFileSync(join(shims, "python3"), `#!/bin/sh\necho "$*" >> "${there.home}/used"\nexit 1\n`, { mode: 0o755 });
  there.env.PATH = `${shims}:${there.env.PATH}`;
  const { link } = connect(t, there);
  await until(() => link.state.phase === "collecting");
  // The fake Corgi calls it too, but not to install corgi-msg.
  assert.ok(!existsSync(join(there.home, "used")) || !readFileSync(join(there.home, "used"), "utf8").includes("hashlib"));
});

test("never replaces somebody else's file", async t => {
  const there = remote(t);
  mkdirSync(dirname(there.command), { recursive: true });
  writeFileSync(there.command, "#!/bin/sh\necho mine\n");
  const { link } = connect(t, there);
  await until(() => link.state.phase === "retrying");
  assert.match(link.state.reason, /belongs to something else/);
  assert.equal(readFileSync(there.command, "utf8"), "#!/bin/sh\necho mine\n");
});

test("ignores a login banner before hello", async t => {
  const there = remote(t);
  const spawn = argv => there.spawn([`echo 'Welcome {'; echo '{"t":"sessions"}'; ${argv.at(-1)}`]);
  const { link, frames } = connect(t, there, { spawn });
  await until(() => link.state.phase === "collecting");
  assert.equal(frames[0].t, "hello");
});

test("a line that is too long ends the connection", async t => {
  const there = remote(t);
  const spawn = () => there.spawn([`echo '{"t":"hello","version":1}'; head -c 200000 /dev/zero | tr '\\0' x; sleep 5`]);
  const { link } = connect(t, there, { spawn });
  await until(() => link.state.phase === "retrying");
  assert.match(link.state.reason, /too much data/);
});

test("a machine without a running Corgi is still collected", async t => {
  const there = remote(t);
  there.down(true);
  const { link, frames } = connect(t, there);
  await until(() => frames.some(f => f.t === "sessions" && f.corgi === false));
  assert.equal(link.state.phase, "collecting");
});

test("a machine turned off while it was away learns so on the next connection", async t => {
  const there = remote(t);
  const first = connect(t, there);
  await until(() => first.link.state.phase === "collecting");
  await until(() => JSON.parse(readFileSync(`${there.state}/config.json`, "utf8")).enabled);
  first.link.stop();
  const { link, frames } = connect(t, there, { spawn: () => there.spawn(["exit 255"]) });
  await until(() => link.state.phase === "retrying");
  const told = link.turnOff();
  assert.equal(link.state.phase, "turning-off");
  link.spawn = there.spawn;
  link.retryNow();
  await told;
  await until(() => JSON.parse(readFileSync(`${there.state}/config.json`, "utf8")).enabled === false);
  assert.equal(link.state.phase, "off");
  assert.deepEqual(frames, []);
});

test("turning off a connected machine reaches it", async t => {
  const there = remote(t);
  const { link } = connect(t, there);
  await until(() => existsSync(`${there.state}/config.json`) && link.state.phase === "collecting");
  await link.turnOff();
  assert.equal(JSON.parse(readFileSync(`${there.state}/config.json`, "utf8")).enabled, false);
  assert.equal(link.state.phase, "off");
});

test("a second home Corgi takes over once, instead of fighting for the machine", async t => {
  const there = remote(t);
  const first = connect(t, there);
  await until(() => first.link.state.phase === "collecting");
  const second = connect(t, there);
  await until(() => first.link.state.phase === "retrying");
  assert.match(first.link.state.reason, /another Corgi/);
  assert.ok(first.link.state.next - Date.now() > 4 * 60_000);
  assert.equal(second.link.state.phase, "collecting");
});

test("a folder that cannot be written is named as the reason", async t => {
  const there = remote(t);
  mkdirSync(there.state, { recursive: true });
  chmodSync(there.state, 0o500);
  const { link } = connect(t, there);
  try {
    await until(() => link.state.phase === "retrying");
    assert.match(link.state.reason, /cannot write/);
  } finally {
    chmodSync(there.state, 0o700);
  }
});

test("a shared login is used only from a private folder of the user", () => {
  const folder = mkdtempSync(join(tmpdir(), "mux-"));
  try {
    assert.ok(isPrivate(folder));
    symlinkSync(folder, `${folder}-link`);
    assert.ok(!isPrivate(`${folder}-link`));
    chmodSync(folder, 0o755);
    assert.ok(!isPrivate(folder));
    assert.ok(!isPrivate(`${folder}-missing`));
  } finally {
    rmSync(`${folder}-link`, { force: true });
    rmSync(folder, { recursive: true, force: true });
  }
});

// Waiting times, with a process that does nothing by itself.
function idle(clock) {
  const children = [];
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => {},
    });
    child.fail = async stderr => {
      child.stderr.write(stderr);
      await clock.advance(0);
      child.emit("close", 255);
    };
    children.push(child);
    return child;
  };
  return { children, spawn };
}
const profile = { target: "tower", executable: "/corgi", socket: "/sock" };

test("a failed login waits five minutes, unless the user asks", async () => {
  const clock = new ManualClock(),
    { children, spawn } = idle(clock);
  const link = createLink({ profile, script: "x", clock, spawn, corgiState: "/s", onFrame() {}, onState() {} });
  link.start();
  await children[0].fail("roland@tower: Permission denied (publickey).\n");
  assert.equal(link.state.phase, "login");
  assert.equal(link.state.next, clock.now() + 5 * 60_000);
  await clock.advance(5 * 60_000 - 1);
  assert.equal(children.length, 1);
  await clock.advance(1);
  assert.equal(children.length, 2);
  await children[1].fail("Host key verification failed.\n");
  assert.match(link.state.reason, /host key/);
  link.retryNow();
  assert.equal(children.length, 3);
  link.stop();
  await clock.advance(60 * 60_000);
  assert.equal(children.length, 3);
});

test("a lost network is tried again after 5 to 60 seconds", async () => {
  const clock = new ManualClock(),
    { children, spawn } = idle(clock);
  const link = createLink({ profile, script: "x", clock, spawn, corgiState: "/s", onFrame() {}, onState() {} });
  link.start();
  for (const wait of [5, 10, 20, 40, 60, 60]) {
    await children.at(-1).fail("ssh: connect to host tower port 22: Operation timed out\n");
    assert.deepEqual(link.state, { phase: "retrying", reason: "Operation timed out", next: clock.now() + wait * 1000 });
    await clock.advance(wait * 1000);
  }
  assert.equal(children.length, 7);
  link.stop();
});

const HELLO = '{"t":"hello","version":1}\n';
function idleLink(clock, more = {}) {
  const { children, spawn } = idle(clock);
  const link = createLink({ profile, script: "x", clock, spawn, corgiState: "/s", onFrame() {}, onState() {}, ...more });
  link.start();
  return { children, link };
}

test("a connection that ends right after hello is not opened again and again", async () => {
  const clock = new ManualClock(),
    { children, link } = idleLink(clock);
  for (let minute = 0; minute < 60; minute++)
    for (let second = 0; second < 60; second++) {
      const child = children.at(-1);
      if (!child.used) {
        child.used = true;
        child.stdout.write(HELLO);
        await clock.advance(0);
        await child.fail("");
      }
      await clock.advance(1000);
    }
  assert.ok(children.length < 70, String(children.length));
  link.stop();
});

test("a flood ends the connection before it costs much", async () => {
  for (const [start, line] of [["", "x\n"], [HELLO, '{"t":"zzz"}\n'], [HELLO, `{"t":"zzz","x":"${"y".repeat(100_000)}"}\n`]]) {
    const clock = new ManualClock(),
      { children, link } = idleLink(clock);
    children[0].stdout.write(start);
    await clock.advance(0);
    for (let i = 0; i < 400 && children.length === 1 && link.state.phase !== "retrying"; i++) {
      children[0].stdout.write(line.repeat(line.length > 1000 ? 1 : 100));
      await clock.advance(0);
    }
    assert.equal(link.state.phase, "retrying");
    assert.match(link.state.reason, /too much data/);
    link.stop();
  }
});

test("a flood of errors ends the connection as well", async () => {
  const clock = new ManualClock(),
    { children, link } = idleLink(clock);
  children[0].stdout.write(HELLO);
  await clock.advance(0);
  for (let i = 0; i < 20 && !children[0].stderr.destroyed; i++) {
    children[0].stderr.write("x".repeat(10_000));
    await clock.advance(0);
  }
  assert.equal(link.state.phase, "retrying");
  assert.match(link.state.reason, /too much data/);
  assert.ok(children[0].stdout.destroyed && children[0].stderr.destroyed);
  link.stop();
});

test("turning off counts only when corgi-msg confirms it", async () => {
  const clock = new ManualClock(),
    { children, link } = idleLink(clock);
  children[0].stdout.write(HELLO);
  await clock.advance(0);
  let told = null;
  void link.turnOff().then(value => (told = value));
  assert.equal(link.state.phase, "turning-off");
  children[0].emit("close", 0); // For example after it heard nothing for long.
  await clock.advance(0);
  assert.equal(told, null);
  assert.equal(link.state.phase, "turning-off");
  await clock.advance(5000);
  children[1].stdout.write(HELLO);
  await clock.advance(5000);
  assert.equal(told, null);
  await clock.advance(10_000);
  children[2].stdout.write(HELLO);
  await clock.advance(0);
  children[2].emit("close", 10);
  await clock.advance(0);
  assert.equal(told, true);
  assert.equal(link.state.phase, "off");
});

test("a silent connection is replaced", async () => {
  const clock = new ManualClock(),
    { children, spawn } = idle(clock);
  const link = createLink({ profile, script: "x", clock, spawn, corgiState: "/s", onFrame() {}, onState() {} });
  link.start();
  children[0].stdout.write('{"t":"hello","version":1}\n');
  await clock.advance(1000);
  assert.equal(link.state.phase, "collecting");
  await clock.advance(119_000);
  assert.equal(link.state.phase, "retrying");
  link.stop();
});

test("the home machine shows every 30 seconds that it is there", async () => {
  const clock = new ManualClock(),
    { children, link } = idleLink(clock);
  let written = "";
  children[0].stdin.on("data", d => (written += d));
  children[0].stdout.write(HELLO);
  for (let i = 0; i < 20; i++) {
    await clock.advance(30_000);
    children[0].stdout.write('{"t":"pong"}\n');
  }
  await clock.advance(0);
  assert.ok(written.split('{"t":"ping"}').length >= 20);
  assert.equal(link.state.phase, "collecting");
  link.stop();
});

test("a connection that says nothing useful is ended", async () => {
  for (const [output, wait, reason] of [
    ["", 45_000, /no answer/],
    ['{"t":"hello","version":2}\n', 0, /another version/],
    [`${HELLO}oops\n`, 0, /unexpected data/],
  ]) {
    const clock = new ManualClock(),
      { children, link } = idleLink(clock),
      signals = [];
    children[0].kill = signal => signals.push(signal);
    children[0].stdout.write(output);
    await clock.advance(wait);
    assert.match(link.state.reason, reason);
    await clock.advance(4000);
    assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
    link.stop();
  }
});

test("paths from Corgi's list are quoted, or refused", async t => {
  const there = remote(t),
    odd = join(there.home, `a 'b" $(c)`);
  mkdirSync(odd);
  writeFileSync(join(odd, "corgi"), readFileSync(there.corgi), { mode: 0o755 });
  writeFileSync(join(odd, "panes.json"), JSON.stringify(sessions));
  const { frames } = connect(t, { ...there, profile: { ...there.profile, executable: join(odd, "corgi") } });
  await until(() => frames.some(f => f.t === "sessions" && f.corgi));
  assert.throws(() => sshCommand({ ...profile, executable: "corgi" }, "/"), /InvalidRemotePath/);
  assert.throws(() => sshCommand({ ...profile, socket: "/a\nb" }, "/"), /InvalidRemotePath/);
});

test("ssh can neither ask, nor become Corgi's shared login", () => {
  const argv = sshCommand(profile, "/state/corgi");
  for (const option of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ControlMaster=no", "ForwardAgent=no"])
    assert.ok(argv.includes(option), option);
  assert.equal(argv[argv.length - 2], "tower");
  assert.throws(() => sshCommand({ ...profile, target: "-oProxyCommand=x" }, "/"), /InvalidSshTarget/);
  assert.equal(classify("ssh: Could not resolve hostname tower"), "network");
});
