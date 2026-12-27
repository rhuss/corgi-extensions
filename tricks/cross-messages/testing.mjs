// Helpers for the tests: a clock moved by hand, a fake `corgi` object as Tricks
// get it, and a temporary home folder with a fake `corgi` executable.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cells } from "./ui.mjs";

export class ManualClock {
  constructor(start = Date.UTC(2026, 11, 24)) {
    this.time = start;
    this.timers = new Set();
  }
  now = () => this.time;
  after = (ms, fn) => {
    const timer = { at: this.time + ms, fn };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  };
  // Runs every timer that falls due, in order, letting promises settle between.
  async advance(ms) {
    const end = this.time + ms;
    await settle();
    for (;;) {
      const next = [...this.timers].filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers.delete(next);
      this.time = Math.max(this.time, next.at);
      next.fn();
      await settle();
    }
    this.time = end;
    await settle();
  }
}

export const realClock = {
  now: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

export async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise(done => setImmediate(done));
}

export async function until(check, ms = 10000, what = "condition") {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw Error(`Timed out waiting for ${what}`);
    await new Promise(done => setTimeout(done, 20));
  }
}

const bytes = value => Buffer.byteLength(value);

// Draws into `views` and enforces the limits Corgi's own runner enforces.
export function fakeCorgi() {
  const views = new Map(),
    saved = new Map(),
    handlers = new Map(),
    sent = [],
    // What the next messages are rejected with, as Corgi does.
    errors = [],
    focused = [];
  let refreshes = 0;
  const parse = text => {
    if (typeof text !== "string" || bytes(text) > 512) throw Error("InvalidString");
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(text)) throw Error("ControlCharacter");
    return text.replace(/\*\*((?:\\.|[^\\*])+)\*\*/g, "$1").replace(/(?<!\\)`((?:\\.|[^\\`])+)`/g, "$1").replace(/\\(.)/gu, "$1");
  };
  const ui = {
    text: (value, color) => ({ kind: "text", text: parse(value), color }),
    row: (...children) => ({ kind: "row", children }),
    column: (...children) => ({ kind: "column", children }),
    button(label, press, { slot } = {}) {
      if (slot !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,38}$/.test(slot)) throw Error("InvalidKey");
      return { kind: "button", text: parse(label), press, slot };
    },
    rule: () => ({ kind: "rule" }),
    gap: () => ({ kind: "gap" }),
  };
  const corgi = {
    ui,
    palette: { faint: "faint", muted: "muted", hot: "hot", warm: "warm", accent: "accent", text: "text", strong: "strong", line: "line" },
    escape: text => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/gu, " ").replace(/[\\*`!()]/g, "\\$&"),
    draw(key, view) {
      if (view.kind !== "title") throw Error("This Trick draws only a title item");
      if ([...view.text].length > 4) throw Error("TitleTooWide");
      const { title, note, open, content } = view.card;
      if (!parse(title).trim() || (note !== undefined && !parse(note))) throw Error("InvalidCard");
      if (open !== undefined && (typeof open !== "string" || !open || open.length > 80)) throw Error("InvalidCard");
      const nodes = all(content),
        slots = nodes.filter(n => n.kind === "button").map(n => n.slot);
      if (nodes.length > 256) throw Error("DrawingTooLarge");
      if (new Set(slots).size !== slots.length) throw Error("DuplicateSlot");
      // Corgi would shorten these, which this Trick wants to do itself.
      const wide = rowsOf(content).find(row => width(row) > 72);
      if (wide) throw Error(`Too wide: ${lines(wide)}`);
      views.delete(key);
      views.set(key, view);
    },
    clear: key => void views.delete(key),
    refresh: () => void refreshes++,
    focus: async agent => void focused.push(typeof agent === "string" ? agent : agent.id),
    message: async (agent, text) => {
      const error = errors.shift() ?? (bytes(JSON.stringify(text)) > 63 * 1024 ? "TextTooLong" : "");
      if (error) throw Error(error);
      sent.push({ agent, text });
      return { delivery: "message", queued: false };
    },
    get: async (key, fallback) => (saved.has(key) ? JSON.parse(saved.get(key)) : fallback),
    set: async (key, value) => {
      const next = new Map(saved).set(key, JSON.stringify(value));
      if (bytes(JSON.stringify([...next])) > 64 * 1024) throw Error("StoreTooLarge");
      saved.set(key, JSON.stringify(value));
    },
    delete: async key => void saved.delete(key),
  };
  const on = (event, fn) => handlers.set(event, [...(handlers.get(event) ?? []), fn]);
  return {
    corgi,
    on,
    views,
    saved,
    sent,
    errors,
    focused,
    refreshes: () => refreshes,
    emit: async (event, value) => {
      for (const fn of handlers.get(event) ?? []) await fn(value);
    },
  };
}

const all = node => [node, ...(node.children ?? []).flatMap(all)];
const rowsOf = node => (node.kind === "column" ? node.children.flatMap(rowsOf) : [node]);
function width(node) {
  if (typeof node === "string") return cells(node);
  if (node.kind === "row") return node.children.reduce((n, child) => n + width(child) + 1, -1);
  if (node.kind === "rule" || node.kind === "gap") return 0;
  return cells(node.text) + (node.kind === "button" ? 4 : 0);
}

// The rows a drawing shows, each as plain text.
export function lines(node) {
  if (typeof node === "string") return [node];
  if (node.kind === "column") return node.children.flatMap(lines);
  if (node.kind === "row") return [node.children.map(child => lines(child).join(" ")).join(" ")];
  if (node.kind === "rule" || node.kind === "gap") return [""];
  return [node.kind === "button" ? `[${node.text}]` : node.text];
}
/** The same without padding, for comparing. */
export const plain = node =>
  lines(node)
    .map(line => line.replace(/\s+/g, " ").replace(/ \]/g, "]").trim())
    .filter(Boolean);
export function buttons(node) {
  if (typeof node === "string" || !["button", "row", "column"].includes(node.kind)) return [];
  if (node.kind === "button") return [node];
  return node.children.flatMap(buttons);
}
export function press(node, label) {
  const found = buttons(node).find(b => b.text.trim() === label);
  if (!found) throw Error(`No button ${label} in:\n${lines(node).join("\n")}`);
  return found.press();
}

const FAKE_CORGI = `#!/usr/bin/env python3
import json, os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
def read(name, default):
    try:
        with open(os.path.join(here, name)) as f: return f.read()
    except OSError: return default
args = sys.argv[1:]
if read("down", "") and args[0] != "watch":
    if "--json" in args: print(json.dumps({"ok": False, "err": "connect ENOENT /x"}), file=sys.stderr)
    else: print("corgi: connect ENOENT /x", file=sys.stderr)
    sys.exit(2)
if args[:2] == ["list", "--json"]:
    panes = [{"id": p["pane"], "name": "", "agent": {"provider": p["conversation"].split(":")[0], "session": p["conversation"].split(":")[1], "name": p["name"], "state": p["state"]}} for p in json.loads(read("panes.json", "[]"))]
    print(json.dumps({"ok": True, "result": {"panes": panes, "headless_sessions": []}}))
elif args[:2] == ["watch", "--json"]:
    last = None
    while True:
        if read("down", ""):
            if last != "down": print(json.dumps({"running": False}), flush=True)
            last = "down"
            time.sleep(0.05)
            if os.getppid() == 1: sys.exit(0)
            continue
        now = read("panes.json", "[]")
        if now != last:
            last = now
            print(json.dumps({"running": True, "workspaces": [{"agents": [{"pane": p["pane"], "title": p["name"], "provider": "claude", "status": p["state"], "session": p["conversation"]} for p in json.loads(now)]}]}), flush=True)
        if os.getppid() == 1: sys.exit(0)
        time.sleep(0.05)
elif args[:1] == ["message"]:
    text = sys.stdin.read()
    error = read("fail", "").strip()
    if error:
        print("corgi: " + error, file=sys.stderr); sys.exit(2)
    with open(os.path.join(here, "messages.jsonl"), "a") as f: f.write(json.dumps({"to": args[1], "text": text}) + "\\n")
    print("sent")
else:
    print("corgi: Usage", file=sys.stderr); sys.exit(2)
`;

// A temporary machine: its own home folder, a fake Corgi with `sessions`.
export function machine(sessions = []) {
  const home = mkdtempSync(join(tmpdir(), "corgi-msg-")),
    corgi = join(home, "corgi", "corgi");
  mkdirSync(join(home, "corgi"));
  writeFileSync(corgi, FAKE_CORGI);
  chmodSync(corgi, 0o755);
  const file = name => join(home, "corgi", name);
  const env = { HOME: home, PATH: process.env.PATH, LANG: "C.UTF-8" };
  const children = [];
  const self = {
    home,
    corgi,
    env,
    profile: { name: "tower", target: "tower", executable: corgi, socket: join(home, "sock"), home },
    state: join(home, ".local", "state", "corgi-msg"),
    command: join(home, ".local", "bin", "corgi-msg"),
    set: value => writeFileSync(file("panes.json"), JSON.stringify(value)),
    fail: name => writeFileSync(file("fail"), name),
    down: value => writeFileSync(file("down"), value ? "1" : ""),
    messages: () =>
      existsSync(file("messages.jsonl"))
        ? readFileSync(file("messages.jsonl"), "utf8").split("\n").slice(0, -1).map(l => JSON.parse(l))
        : [],
    // Runs the remote part of an `ssh` command line here, without SSH.
    spawn: argv => {
      const child = spawn("sh", ["-c", argv.at(-1)], { env, stdio: "pipe" });
      children.push(child);
      return child;
    },
    run: (args, input = "", pane = "12") =>
      new Promise(done => {
        const child = spawn("python3", [self.command, ...args], { env: { ...env, CORGI_PANE: pane }, stdio: "pipe" });
        let out = "",
          err = "";
        child.stdout.on("data", d => (out += d));
        child.stderr.on("data", d => (err += d));
        child.stdin.on("error", () => {});
        child.on("close", code => done({ code, out, err }));
        child.stdin.end(input);
      }),
    // Only when nothing runs there any more, or it would come back.
    remove: async () => {
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null) {
          const gone = new Promise(done => child.once("exit", done));
          child.kill("SIGKILL");
          await gone;
        }
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
  self.set(sessions);
  return self;
}
