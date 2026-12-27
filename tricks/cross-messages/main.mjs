// cross-messages: lets agent sessions on other machines write to sessions here.
//
// This Trick keeps one SSH connection to each machine you enable, collects the
// messages that sessions there leave with `corgi-msg`, and delivers them once
// you allowed it. Remote machines get no other access and never connect here.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { isMachineName } from "./format.mjs";
import { DAY, KEEP, openJournal } from "./journal.mjs";
import { createLink } from "./link.mjs";
import { createRouter } from "./router.mjs";
import { createUi, MAX_MACHINES } from "./ui.mjs";

const systemClock = {
  now: () => Date.now(),
  after(ms, fn) {
    // Corgi ends a Trick on any uncaught error and doesn't start it again.
    const timer = setTimeout(safe(fn), ms);
    return () => clearTimeout(timer);
  },
};

// Corgi logs only the first error of a Trick, so the panel shows the last one.
let problem = null;
function report(error) {
  problem = { at: Date.now(), reason: String(error?.message ?? error) };
  console.error("cross-messages:", problem.reason);
}
function safe(fn) {
  return (...args) => {
    try {
      const result = fn(...args);
      if (typeof result?.then !== "function") return result;
      return result.then(
        value => value,
        error => report(error),
      );
    } catch (error) {
      report(error);
    }
  };
}

function corgiFolder(env) {
  return join(env.CORGI_ENV_BASE ?? env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "corgi");
}

/** The machines Corgi knows, as it stored them. */
class Catalog {
  constructor(file) {
    this.file = file;
    this.mtime = null;
    this.profiles = [];
    this.problem = "";
  }
  read() {
    try {
      const { mtimeMs } = statSync(this.file);
      if (mtimeMs !== this.mtime) {
        const { version, machines } = JSON.parse(readFileSync(this.file, "utf8"));
        if (version !== 1 || !Array.isArray(machines)) throw Error("it has a new format");
        this.profiles = machines.filter(m => isMachineName(m?.name));
        this.mtime = mtimeMs;
        this.problem = "";
      }
    } catch (error) {
      if (error.code === "ENOENT") this.profiles = [];
      else this.problem = `Corgi's list of machines cannot be read: ${error.message}`;
    }
    return this.profiles;
  }
}

const identity = ({ target, home, socket }) => ({ target, home, socket });
const same = (a, b) => a.target === b.target && a.home === b.home && a.socket === b.socket;

export async function start(on, corgi, options = {}) {
  const {
    clock: outer = systemClock,
    env = process.env,
    run = argv => spawn(argv[0], argv.slice(1), { stdio: "pipe" }),
    host = hostname(),
    state = join(homedir(), ".local", "state", "corgi-msg"),
    script = readFileSync(new URL("./corgi-msg", import.meta.url)),
  } = options;
  const timers = new Set();
  const clock = {
    now: outer.now,
    after(ms, fn) {
      const cancel = outer.after(ms, () => {
        timers.delete(cancel);
        safe(fn)();
      });
      timers.add(cancel);
      return () => {
        timers.delete(cancel);
        cancel();
      };
    },
  };
  const corgiState = corgiFolder(env),
    catalog = new Catalog(join(corgiState, "remote", "machines.json")),
    links = new Map(),
    leaving = new Map();

  let settings = await corgi.get("machines", {});
  let homeName = await corgi.get("home_name", null);
  const taken = () => catalog.read().some(p => p.name === homeName);
  if (!isMachineName(homeName) || taken()) {
    homeName = host.split(".")[0].toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^-+/, "").slice(0, 40) || "home";
    if (homeName === "local" || taken()) homeName += "-home";
    // Without it, the same name is found again next time.
    await corgi.set("home_name", homeName).catch(report);
  }

  const runtime = createHash("sha256").update(env.CORGI_SOCKET ?? "").digest("hex").slice(0, 12);
  const journal = openJournal(join(state, "home", runtime), clock);
  let ui = null,
    drawing = false,
    enabledBefore = "";
  const redraw = () => {
    if (drawing || !ui) return;
    drawing = true;
    clock.after(100, () => {
      drawing = false;
      ui.draw();
      // The popover cards depend on which machines are enabled.
      const now = JSON.stringify([machines.list().map(m => [m.name, m.active]), router.permissions().map(p => p.id)]);
      if (now !== enabledBefore) {
        enabledBefore = now;
        corgi.refresh();
      }
    });
  };
  const router = createRouter({
    clock,
    journal,
    store: corgi,
    homeName,
    deliverHome: (pane, text) => corgi.message(`pane:${pane}`, text),
    link: name => links.get(name) ?? null,
    onChange: safe(redraw),
  });
  await router.load();

  /** Corgi's entry for an enabled machine, unless it now means another one. */
  const profile = name => {
    const found = catalog.read().find(p => p.name === name);
    return found && settings[name] && same(found, settings[name]) ? found : null;
  };
  const isEnabled = name => !!settings[name]?.enabled && !!profile(name);

  function link(entry, { onFrame = () => {}, onState = redraw } = {}) {
    return createLink({
      profile: entry,
      script,
      clock: outer, // A link ends its own timers, and some must outlive stop().
      corgiState,
      spawn: run,
      onFrame: safe(onFrame),
      onState: safe(onState),
    });
  }
  function connect(name) {
    if (links.has(name)) return;
    const created = link(profile(name), {
      onFrame(frame) {
        if (links.get(name) !== created) return;
        if (frame.t === "hello") created.send({ t: "welcome", version: 1, name, home: homeName });
        router.receive(name, frame);
      },
      onState({ phase }) {
        if (links.get(name) === created && phase !== "collecting") router.disconnected(name);
        redraw();
      },
    });
    links.set(name, created);
    created.start();
  }
  function leave(name) {
    const entry = profile(name);
    if (leaving.has(name)) return;
    const current = links.get(name) ?? (entry && link(entry));
    links.delete(name);
    if (!current) return void safe(forget)(name);
    leaving.set(name, current);
    void safe(async () => {
      const told = await current.turnOff();
      if (!told || leaving.get(name) !== current) return;
      leaving.delete(name);
      await forget(name);
      redraw();
    })();
  }
  async function forget(name) {
    if (settings[name]?.enabled) return;
    await change(without(name));
  }
  /** Brings connections in line with settings and Corgi's list. */
  function sync() {
    // A machine that Corgi forgot can't be told that messaging is off.
    const forgotten = new Set();
    for (const [name, current] of leaving)
      if (!profile(name)) {
        forgotten.add(name);
        leaving.delete(name);
        current.stop();
        void safe(forget)(name);
      }
    for (const [name, current] of links)
      if (!isEnabled(name)) {
        links.delete(name);
        current.stop();
      }
    for (const [name, value] of Object.entries(settings)) {
      if (forgotten.has(name)) continue;
      if (value.off_pending && clock.now() - value.off_pending > KEEP) {
        leaving.get(name)?.stop();
        leaving.delete(name);
        void safe(forget)(name);
      } else if (value.off_pending) leave(name);
      else if (isEnabled(name)) connect(name);
    }
    router.setMachines([...links.keys()]);
    safe(announce)();
    redraw();
  }

  let announced = "";
  /** For agents on this machine: which name others use for it. */
  function announce() {
    const next = JSON.stringify({ name: homeName, machines: [...links.keys()] });
    if (next === announced) return;
    mkdirSync(state, { recursive: true, mode: 0o700 });
    writeFileSync(join(state, "home.json.new"), next + "\n", { mode: 0o600 });
    renameSync(join(state, "home.json.new"), join(state, "home.json"));
    announced = next;
  }

  let changing = Promise.resolve();
  /** Saves first, so that a failure leaves everything as it was, and one
   * change after the other, so that none undoes another one. */
  function change(update) {
    const done = changing.then(async () => {
      const next = update(settings);
      await corgi.set("machines", next);
      settings = next;
    });
    changing = done.catch(() => {});
    return done;
  }
  const without = name => all => Object.fromEntries(Object.entries(all).filter(([other]) => other !== name));
  const machines = {
    /** Every machine that Corgi knows or the user enabled. `active` ones are
     * enabled and have a connection, or try to get one. */
    list() {
      const known = catalog.read().map(p => p.name),
        lost = Object.keys(settings).filter(name => settings[name].enabled && !known.includes(name));
      return [...known, ...lost].map(name => {
        const current = links.get(name) ?? leaving.get(name);
        let state = current?.state ?? { phase: "off", reason: "", next: null };
        if (!current && settings[name]?.enabled)
          state = {
            phase: "changed",
            reason: known.includes(name) ? "its entry in Corgi changed, enable it again" : "Corgi does not know it any more",
            next: null,
          };
        return { name, active: links.has(name), state };
      });
    },
    full: () => links.size + leaving.size >= MAX_MACHINES,
    problem() {
      if (catalog.problem) return catalog.problem;
      return problem && clock.now() - problem.at < DAY ? `Last error: ${problem.reason}` : "";
    },
    async enable(name) {
      const entry = catalog.read().find(p => p.name === name);
      if (!entry || links.has(name) || leaving.has(name) || machines.full()) return;
      await change(all => ({ ...all, [name]: { enabled: true, ...identity(entry) } }));
      sync();
    },
    async disable(name) {
      if (!links.has(name)) {
        // Its entry changed or is gone: there is nobody to tell.
        if (settings[name] && !leaving.has(name)) await change(without(name));
        return;
      }
      await change(all => ({ ...all, [name]: { ...all[name], enabled: false, off_pending: clock.now() } }));
      leave(name);
      sync();
    },
    retryNow: name => (links.get(name) ?? leaving.get(name))?.retryNow(),
  };
  ui = createUi({ corgi, router, machines, homeName, clock });

  on("snapshot", ({ agents }) =>
    safe(() =>
      router.setHomeSessions(
        agents
          .filter(a => a.id.startsWith("pane:"))
          .map(a => ({
            pane: Number(a.id.slice(5)),
            conversation: a.session ? `${a.provider}:${a.session}` : "",
            name: a.name,
            state: a.state,
          })),
      ),
    )(),
  );
  on("ui:agent.popover", context => safe(() => ui.popover(context))());

  const every = (ms, fn) => {
    const next = () => {
      clock.after(ms, next);
      safe(fn)();
    };
    clock.after(ms, next);
  };
  every(60_000, sync);
  every(DAY, () => router.compact());
  safe(sync)();
  safe(() => ui.draw())();
  const stop = () => {
    for (const current of [...links.values(), ...leaving.values()]) current.stop();
    for (const cancel of timers) cancel();
  };
  return { router, machines, stop };
}

export async function register(on, corgi) {
  await start(on, corgi);
}
