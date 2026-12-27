// One SSH connection to one machine. It installs `corgi-msg` there, runs
// `corgi-msg serve` and passes JSON lines in both directions. Remote machines
// never connect to this one.
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { cleanName } from "./format.mjs";

const MAX_LINE = 128 * 1024,
  MAX_BANNER = 64 * 1024,
  MAX_ERRORS = 64 * 1024;
const PING = 30_000,
  SILENCE = 90_000,
  CONNECT = 45_000,
  LOGIN_WAIT = 5 * 60_000,
  NETWORK_WAIT = [5_000, 10_000, 20_000, 40_000, 60_000],
  // A connection counts as good after this long, not as soon as it is open.
  STABLE = 60_000,
  LEAVE = 5_000,
  // `corgi-msg serve` ends with this only after it has stored "off".
  OFF_STORED = 10,
  // Corgi ends a Trick that uses too much of the processor, so one machine
  // must not keep it busy. At the start, all waiting messages come at once.
  FRAMES = { burst: 2_000, perSecond: 20 },
  BYTES = { burst: 8 * 1024 * 1024, perSecond: 256 * 1024 };

// Runs on the remote machine, before `corgi-msg` is there. It reads exactly the
// announced number of bytes, so the frames after them stay for `serve`.
// It must not contain a single quote.
// The installed file names the interpreter that runs this, see CHOOSE.
const BOOTSTRAP = `import hashlib, json, os, sys
def read(n):
    b = b""
    while len(b) < n:
        c = os.read(0, n - len(b))
        if not c: sys.exit(3)
        b += c
    return b
def stop(reason):
    print("\\n" + json.dumps({"t": "error", "reason": reason}), flush=True)
    sys.exit(4)
line = b""
while not line.endswith(b"\\n"): line += read(1)
head = json.loads(line)
data = read(head["size"])
if hashlib.sha256(data).hexdigest() != head["sha256"]: stop("corgi-msg arrived damaged")
if sys.version_info < (3, 9): stop("Python 3.9 or later is needed")
python = sys.executable
if len(python) < 120 and not any(c.isspace() for c in python):
    data = b"#!" + os.fsencode(python) + b"\\n" + data.split(b"\\n", 1)[1]
path = os.path.expanduser("~/.local/bin/corgi-msg")
try:
    old = None
    if os.path.lexists(path):
        with open(path, "rb") as f: old = f.read()
        if b"corgi-extensions/cross-messages" not in old[:300]: stop("~/.local/bin/corgi-msg belongs to something else")
    if old != data:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        temp = path + "." + str(os.getpid())
        with open(temp, "wb") as f: f.write(data)
        os.chmod(temp, 0o755)
        os.replace(temp, path)
except OSError as e: stop("cannot install corgi-msg: " + str(e))
print(flush=True)
os.execv(python, [python, path, "serve", *sys.argv[1:]])
`;

// "python3" on the PATH can be a shim of mise or pyenv, which installs the
// Python of the project whose folder it is used in. So the system's own comes
// first, if it is new enough. On a Mac without developer tools, that one only
// opens a dialog. The check must not read the input, which is for BOOTSTRAP.
const CHOOSE =
  "p=/usr/bin/python3; " +
  "{ [ \"$(uname)\" != Darwin ] && [ -x $p ] && " +
  "$p -c 'import sys; sys.exit(sys.version_info < (3, 9))' </dev/null >/dev/null 2>&1; } || p=python3; ";

const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
// As Corgi does it: double quotes survive POSIX shells and fish alike.
const shell = script => `sh -c "${script.replace(/[\\$"`]/g, "\\$&")}"`;

/** Everybody can create files in /tmp, so Corgi checks its folder, too. */
export function isPrivate(folder) {
  try {
    const found = lstatSync(folder);
    return found.isDirectory() && found.uid === process.getuid() && (found.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

export function sshCommand(profile, corgiState) {
  const { target, executable, socket } = profile;
  if (!target || target.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(target)) throw Error("InvalidSshTarget");
  if ([executable, socket].some(path => !path?.startsWith("/") || /[\x00-\x1f\x7f]/.test(path)))
    throw Error("InvalidRemotePath");
  // Corgi's own shared login for this machine. This connection may use it, but
  // must never become it: Corgi kills a Trick's processes on every reload.
  const key = createHash("sha256").update(corgiState).update("\0").update(target).digest("hex").slice(0, 20),
    folder = `/tmp/corgi-mux-${process.getuid?.() ?? "user"}`,
    shared = isPrivate(folder) ? `${folder}/${key}-%C` : "none";
  const options = [
    "ControlMaster=no",
    "BatchMode=yes",
    "StrictHostKeyChecking=yes",
    "ConnectTimeout=30",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=3",
    "ForwardAgent=no",
    "ForwardX11=no",
    "ClearAllForwardings=yes",
    "PermitLocalCommand=no",
    "RemoteCommand=none",
  ];
  return [
    "ssh",
    "-S",
    shared,
    "-T",
    ...options.flatMap(option => ["-o", option]),
    "--",
    target,
    shell(`${CHOOSE}exec $p -c ${quote(BOOTSTRAP)} ${quote(executable)} ${quote(socket)}`),
  ];
}

export function classify(stderr) {
  return /host key verification failed|remote host identification has changed|no .*host key is known|permission denied \(|authentication failed|too many authentication failures|signing failed|no supported authentication methods/i.test(
    stderr,
  )
    ? "login"
    : "network";
}

function explain(stderr, kind) {
  if (kind === "login")
    return /host key|host identification/i.test(stderr) ? "host key not accepted" : "needs your login";
  const last = stderr
    .split("\n")
    .map(line => line.trim())
    .findLast(line => line.startsWith("ssh: "));
  if (last) return last.slice(last.lastIndexOf(": ") + 2).slice(0, 80);
  if (/python3.*not found/i.test(stderr)) return "python3 is missing there";
  const own = stderr.match(/^corgi-msg: .+$/gm)?.at(-1);
  if (own) return cleanName(own.slice("corgi-msg: ".length));
  return "connection lost";
}

class Link {
  constructor({ profile, script, clock, spawn, onFrame, onState, corgiState }) {
    Object.assign(this, { clock, spawn, onFrame, onState });
    this.command = sshCommand(profile, corgiState);
    this.script = Buffer.from(script);
    this.state = { phase: "off", reason: "", next: null };
    this.failures = 0;
    this.child = null;
    this.timers = new Set();
    this.leaving = null;
    this.told = false;
  }
  become(phase, reason = "", next = null) {
    if (this.leaving && phase !== "off") phase = "turning-off";
    this.state = { phase, reason, next };
    this.onState(this.state);
  }
  later(ms, fn) {
    const cancel = this.clock.after(ms, () => {
      this.timers.delete(cancel);
      fn();
    });
    this.timers.add(cancel);
    return cancel;
  }
  clearTimers() {
    for (const cancel of this.timers) cancel();
    this.timers.clear();
  }
  start() {
    if (!this.child) this.connect();
  }
  retryNow() {
    if (this.child || (this.state.phase === "off" && !this.leaving)) return;
    this.connect();
  }
  connect() {
    this.clearTimers();
    this.become("connecting");
    let child;
    try {
      child = this.spawn(this.command);
    } catch (error) {
      this.ended(null, String(error.message));
      return;
    }
    this.child = child;
    this.ready = false;
    this.told = false;
    this.heard = this.clock.now();
    this.budget = { at: this.clock.now(), frames: FRAMES.burst, bytes: BYTES.burst };
    let pending = "",
      banner = 0,
      stderr = "",
      errors = 0;
    const current = () => this.child === child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (!current()) return;
      if (!this.ready && (banner += chunk.length) > MAX_BANNER) return this.drop(child, "too much data before the start");
      pending += chunk;
      let end;
      while (current() && (end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        const size = Buffer.byteLength(line);
        if (size > MAX_LINE) return this.drop(child, "too much data in one line");
        if (this.ready && !this.spend(size)) return this.drop(child, "too much data");
        this.line(child, line);
      }
      if (Buffer.byteLength(pending) > MAX_LINE) this.drop(child, "too much data in one line");
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      stderr = (stderr + chunk).slice(-4096);
      if ((errors += chunk.length) > MAX_ERRORS) this.drop(child, "too much data");
    });
    // `corgi-msg` may report an error now and then, for weeks.
    const forget = () => {
      errors = 0;
      this.later(60 * 60_000, forget);
    };
    this.later(60 * 60_000, forget);
    child.stdin.on("error", () => {});
    child.on("error", error => this.ended(child, String(error.message)));
    child.on("close", code => this.ended(child, stderr, "", code));
    const hash = createHash("sha256").update(this.script).digest("hex");
    child.stdin.write(JSON.stringify({ size: this.script.length, sha256: hash }) + "\n");
    child.stdin.write(this.script);
    this.later(CONNECT, () => !this.ready && this.drop(child, "no answer"));
  }
  spend(size) {
    const b = this.budget,
      now = this.clock.now(),
      seconds = Math.max(0, now - b.at) / 1000;
    b.at = now;
    b.frames = Math.min(FRAMES.burst, b.frames + seconds * FRAMES.perSecond) - 1;
    b.bytes = Math.min(BYTES.burst, b.bytes + seconds * BYTES.perSecond) - size;
    return b.frames >= 0 && b.bytes >= 0;
  }
  line(child, line) {
    let frame = null;
    try {
      frame = JSON.parse(line);
    } catch {
      // A login banner before "hello"; afterwards nobody else may write here.
    }
    const valid = frame && typeof frame === "object" && typeof frame.t === "string";
    if (valid && frame.t === "error") {
      // Coming back at once would only push the other one out again.
      const wait = frame.kind === "replaced" ? LOGIN_WAIT : 0;
      return this.drop(child, cleanName(frame.reason) || "corgi-msg could not start", wait);
    }
    if (this.told) return;
    if (!this.ready) {
      if (!valid || frame.t !== "hello") return;
      if (frame.version !== 1) return this.drop(child, "corgi-msg has another version");
      this.ready = true;
      this.heard = this.clock.now();
      this.later(STABLE, () => (this.failures = 0));
      if (this.leaving) return this.leave();
      this.become("collecting");
      this.later(PING, () => this.ping(child));
    } else if (!valid) return this.drop(child, "unexpected data");
    this.heard = this.clock.now();
    this.onFrame(frame);
  }
  ping(child) {
    if (this.child !== child) return;
    if (this.clock.now() - this.heard > SILENCE) return this.drop(child, "no answer");
    this.send({ t: "ping" });
    this.later(PING, () => this.ping(child));
  }
  send(frame) {
    if (!this.child || !this.ready) return false;
    // A connection that takes nothing any more must not fill the memory.
    if (this.child.stdin.writableLength > 4 * 1024 * 1024) {
      this.drop(this.child, "connection too slow");
      return false;
    }
    this.child.stdin.write(JSON.stringify(frame) + "\n");
    return true;
  }
  drop(child, reason, wait = 0) {
    if (this.child !== child) return;
    this.end(child);
    this.ended(child, "", reason, null, wait);
  }
  end(child) {
    // Reading on would cost as much as before, until the process has ended.
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
    child.kill("SIGTERM");
    const cancel = this.clock.after(3000, () => child.kill("SIGKILL"));
    child.once("close", cancel);
  }
  ended(child, stderr, reason = "", code = null, longer = 0) {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    this.clearTimers();
    if (this.told && code === OFF_STORED) {
      this.leaving.done(true);
      this.become("off");
      return;
    }
    const kind = reason ? "network" : classify(stderr),
      wait = longer || (kind === "login" ? LOGIN_WAIT : NETWORK_WAIT[Math.min(this.failures++, NETWORK_WAIT.length - 1)]);
    this.become(kind === "login" ? "login" : "retrying", reason || explain(stderr, kind), this.clock.now() + wait);
    this.later(wait, () => this.connect());
  }
  /** Tells the machine that messaging is off, as soon as it can be told.
   * Resolves to false when this link was stopped before that. */
  turnOff() {
    if (!this.leaving) {
      let done;
      const told = new Promise(resolve => (done = resolve));
      this.leaving = { told, done };
      if (this.ready) this.leave();
      else if (this.child) this.become("connecting");
      else if (this.state.phase === "off") this.connect();
      else this.become("turning-off", this.state.reason, this.state.next);
    }
    return this.leaving.told;
  }
  leave() {
    const { child } = this;
    this.send({ t: "off" });
    this.told = true;
    this.become("turning-off");
    this.later(LEAVE, () => this.drop(child, "no answer"));
  }
  stop() {
    const child = this.child;
    this.child = null;
    this.ready = false;
    this.clearTimers();
    if (child) this.end(child);
    this.leaving?.done(false);
    this.become("off");
  }
}

export const createLink = options => new Link(options);
