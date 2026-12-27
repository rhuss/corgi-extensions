// Decides what happens to each message. Remote machines only announce
// messages; permission, order, limits and delivery are decided here.
import { createHash, randomUUID } from "node:crypto";
import { cleanName, isConversation, isMachineName, isMessageId, isPane, render } from "./format.mjs";
import { DAY, KEEP } from "./journal.mjs";

const SECOND = 1000,
  MINUTE = 60 * SECOND;
const PER_MINUTE = 20,
  MAX_WAITING = 500,
  // Of one machine, so that no machine can fill the list for the others.
  MAX_SESSIONS = 100,
  MAX_QUESTIONS = 5,
  PREVIEW = 400,
  // Of permissions and of refusals each. Corgi stores 64 KiB for a Trick.
  MAX_DECISIONS = 24 * 1024,
  // Of the refusals, so that one machine cannot use up the room.
  MAX_REFUSALS = 8 * 1024,
  // `corgi.message` and a line for `corgi-msg serve` take a little more.
  MAX_RENDERED = 62 * 1024,
  MAX_DIRECTORY = 100 * 1024,
  TICK = 5 * SECOND,
  // A pane may only be coming back after a restart of Corgi.
  MISSING_TARGET = MINUTE,
  MISSING_CONVERSATION = 10 * MINUTE,
  // `corgi-msg` announces a message without an answer every 60 seconds.
  HELD = 3 * MINUTE,
  FETCH = 30 * SECOND,
  // `corgi-msg` gives up after 45 seconds and then answers.
  RESULT = 90 * SECOND;

// What Corgi says before it has sent anything.
// AgentNotRunning: asleep in its pane, or gone, which judge() finds out.
const LATER = new Set(["AgentBlocked", "AgentBusy", "AgentNotRunning", "NoCorgi"]);
const NEVER = new Set(["NoAgent", "AmbiguousAgent", "PasteUnsupported", "TextTooLong", "InvalidMessage"]);

const partyKey = p => `${p.machine}/${p.conversation}`;
const pairKey = (a, b) => [partyKey(a), partyKey(b)].sort().join(" ");
const size = value => Buffer.byteLength(JSON.stringify(value));

class Router {
  constructor({ clock, journal, store, homeName, deliverHome, link, onChange }) {
    Object.assign(this, { clock, journal, store, homeName, deliverHome, link, onChange });
    this.machines = new Map([[homeName, this.machine(homeName)]]);
    this.saved = { permissions: [], refusals: [] };
    this.errors = new Map();
    this.missing = new Map();
    this.waits = new Map();
    /** Per target, the end of the delivery that is under way there. */
    this.locks = new Map();
    this.order = 0;
    this.deciding = Promise.resolve();
    /** The machine whose question was answered last. */
    this.answered = "";
    /** The question on the card. It stays there until it is answered or gone. */
    this.current = null;
    /** Why the last decision was not taken, or "". */
    this.problem = "";
    this.index();
  }
  /** Looking up a decision happens for every message on every change. */
  index() {
    const { permissions, refusals } = this.saved;
    this.pairs = new Set(permissions.filter(p => p.kind === "pair").map(p => pairKey(p.a, p.b)));
    this.wholes = new Map(permissions.filter(p => p.kind === "machine").map(p => [`${p.machine} ${partyKey(p.target)}`, p]));
    this.refused = new Set(refusals.map(r => pairKey(r.a, r.b)));
  }
  machine(name) {
    return {
      name,
      connected: false,
      corgi: true,
      sessions: null,
      messages: new Map(),
      recent: this.journal.deliveredSince(name, this.clock.now() - MINUTE),
      starting: 0,
      held: null,
      directory: "",
      directoryAt: -Infinity,
    };
  }
  async load() {
    this.saved = {
      permissions: await this.store.get("permissions", []),
      refusals: await this.store.get("refusals", []),
    };
    this.index();
    const tick = () => {
      this.clock.after(TICK, tick);
      this.tick();
    };
    this.clock.after(TICK, tick);
  }

  // Input

  setMachines(enabled) {
    for (const name of [...this.machines.keys()])
      if (name !== this.homeName && !enabled.includes(name)) {
        this.disconnected(name);
        this.machines.delete(name);
      }
    for (const name of enabled) if (!this.machines.has(name)) this.machines.set(name, this.machine(name));
    this.changed();
  }
  setHomeSessions(sessions) {
    this.machines.get(this.homeName).connected = true;
    this.takeSessions(this.machines.get(this.homeName), sessions);
  }
  receive(name, frame) {
    const m = this.machines.get(name);
    if (!m || name === this.homeName) return;
    switch (frame.t) {
      case "hello":
        this.disconnected(name);
        m.connected = true;
        m.directory = "";
        m.held = null;
        break;
      case "sessions":
        m.corgi = frame.corgi === true;
        // Without Corgi, nobody knows which conversations have ended.
        if (m.corgi) return this.takeSessions(m, frame.sessions);
        m.sessions = null;
        break;
      case "message":
        this.announced(m, frame);
        break;
      case "text":
      case "result": {
        const wait = isMessageId(frame.id) && this.waits.get(`${frame.t} ${name} ${frame.id}`);
        if (wait) wait.done(frame);
        return;
      }
      default:
        return;
    }
    this.changed();
  }
  disconnected(name) {
    const m = this.machines.get(name);
    if (!m) return;
    m.connected = false;
    m.sessions = null;
    for (const wait of [...this.waits.values()]) if (wait.machine === name) wait.done(null);
    this.changed();
  }
  takeSessions(m, list) {
    if (!Array.isArray(list)) return;
    const before = new Map((m.sessions ?? []).map(s => [s.pane, s]));
    const sessions = list
      .filter(s => isPane(s?.pane))
      .slice(0, MAX_SESSIONS)
      .map(s => ({
        pane: s.pane,
        conversation: isConversation(s.conversation) ? s.conversation : "",
        name: cleanName(s.name),
        state: typeof s.state === "string" && /^[a-z]{1,20}$/.test(s.state) ? s.state : "unknown",
      }));
    // Corgi reports up to ten times per second, mostly what no one here needs.
    if (m.sessions && JSON.stringify(m.sessions) === JSON.stringify(sessions)) return;
    m.sessions = sessions;
    // A session that did something may be able to take a message now.
    for (const message of this.all())
      if (message.to.machine === m.name) {
        const now = m.sessions.find(s => s.pane === message.to.pane);
        if (now && now.state !== before.get(now.pane)?.state) message.after = message.soonest;
      }
    this.changed();
  }
  announced(m, frame) {
    const { id, seq, sent, from, to, sha256, chars, preview } = frame;
    if (
      !isMessageId(id) ||
      ![seq, sent, chars].every(Number.isSafeInteger) ||
      !isPane(from?.pane) ||
      !isPane(to?.pane) ||
      typeof preview !== "string" ||
      typeof sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      !isConversation(from.conversation) ||
      [...preview].length !== Math.min(chars, PREVIEW)
    ) {
      // Only its identifier can be used, and nothing of it is kept.
      if (isMessageId(id)) this.tell(m.name, id, "failed", "the message is damaged");
      return;
    }
    const known = this.journal.get(m.name, id);
    if (known) {
      // Still under way here, or the machine missed the outcome.
      if (known.state !== "delivering") this.tell(m.name, id, known.state, known.reason ?? "");
      return;
    }
    const again = m.messages.get(id);
    if (again) {
      this.tell(m.name, id, again.told ?? "waiting", again.reason);
      return;
    }
    const now = this.clock.now();
    // One that had to stay there holds back the later ones, or they would
    // overtake it. It is announced again, unless that machine gave it up.
    if (m.held && (m.held.seq >= seq || now - m.held.at > HELD)) m.held = null;
    // Without the journal, nobody knows whether it has been delivered before.
    if (m.held || !this.journal.loaded || m.messages.size >= MAX_WAITING || this.journal.isFull(m.name)) {
      m.held ??= { seq, at: now };
      return;
    }
    const message = {
      machine: m.name,
      id,
      sent,
      sha256,
      chars,
      preview,
      from: { machine: m.name, pane: from.pane, conversation: from.conversation, name: cleanName(from.name) },
      to: { machine: isMachineName(to.machine) ? to.machine : "", pane: to.pane, conversation: "" },
      order: ++this.order,
      after: 0,
      soonest: 0,
      tries: 0,
      pair: null,
      missingSince: null,
      told: null,
      reason: "",
    };
    m.messages.set(id, message);
  }

  // Decisions by the user, called from ui.mjs only

  /** First the one on the card, which nothing may replace while the user reads
   * it. Then the first few of each machine, taking turns, so that no machine
   * can hide the questions of another one behind its own. */
  questions() {
    const seen = new Set(),
      perMachine = new Map();
    for (const message of this.all()) {
      if (message.told !== "waiting-for-permission" || seen.has(message.pair)) continue;
      const list = perMachine.get(message.machine) ?? [];
      perMachine.set(message.machine, list);
      if (list.length >= MAX_QUESTIONS) continue;
      seen.add(message.pair);
      const id = `${message.machine}/${message.id}`;
      list.push({
        id,
        from: { machine: message.machine, pane: message.from.pane, name: message.from.name },
        to: {
          machine: message.to.machine,
          pane: message.to.pane,
          name: this.session(message.to)?.name ?? "",
          conversation: message.to.conversation,
        },
        preview: message.preview,
        chars: message.chars,
        error: this.errors.get(id) ?? "",
      });
    }
    const turns = [],
      names = [...perMachine.keys()].sort(),
      next = names.findIndex(name => name > this.answered),
      order = next > 0 ? [...names.slice(next), ...names.slice(0, next)] : names;
    for (let i = 0; i < MAX_QUESTIONS; i++) for (const name of order) if (perMachine.get(name)[i]) turns.push(perMachine.get(name)[i]);
    const shown = turns.findIndex(q => q.id === this.current);
    if (shown > 0) turns.unshift(...turns.splice(shown, 1));
    this.current = turns[0]?.id ?? null;
    return turns;
  }
  permissions() {
    return this.saved.permissions;
  }
  refusals() {
    return this.saved.refusals;
  }
  allow(questionId) {
    return this.answer(questionId, "permissions", (a, b) => ({ id: randomUUID(), kind: "pair", a, b, granted: this.clock.now() }));
  }
  refuse(questionId) {
    return this.answer(questionId, "refusals", (a, b) => ({ id: randomUUID(), a, b, refused: this.clock.now() }));
  }
  answer(questionId, list, entry) {
    return this.decide(async () => {
      const message = this.all().find(m => `${m.machine}/${m.id}` === questionId);
      if (message?.told !== "waiting-for-permission") return false;
      const { from, to } = message;
      const a = { machine: from.machine, conversation: from.conversation, name: from.name },
        b = { machine: to.machine, conversation: to.conversation, name: this.session(to)?.name ?? "" };
      const saved = await this.save({ ...this.saved, [list]: [...this.saved[list], entry(a, b)] }, list);
      if (!saved) this.errors.set(questionId, this.problem);
      // Also when that failed, or this machine would keep the card for itself.
      this.answered = message.machine;
      this.current = null;
      return saved;
    });
  }
  allowMachine(machine, target) {
    return this.decide(async () => {
      if (machine === target.machine || !isConversation(target.conversation)) return false;
      if (this.machinePermission(machine, target)) return true;
      const { conversation, name } = target;
      const permission = {
        id: randomUUID(),
        kind: "machine",
        machine,
        target: { machine: target.machine, conversation, name: cleanName(name) },
        granted: this.clock.now(),
      };
      return this.save({ ...this.saved, permissions: [...this.saved.permissions, permission] }, "permissions");
    });
  }
  revoke(id) {
    return this.remove("permissions", id);
  }
  lift(id) {
    return this.remove("refusals", id);
  }
  remove(list, id) {
    return this.decide(() => this.save({ ...this.saved, [list]: this.saved[list].filter(e => e.id !== id) }, list));
  }
  /** One decision at a time, each based on the one before. */
  decide(run) {
    const next = this.deciding.then(run).finally(() => this.changed());
    this.deciding = next.catch(() => {});
    return next;
  }
  /** Saves first: what isn't on disk was never decided. False with the reason
   * in `problem` when that failed. */
  async save(next, list) {
    this.problem = "";
    const added = next[list].length > this.saved[list].length ? next[list].at(-1) : null;
    if (added && list === "refusals" && size(next[list].filter(r => r.a.machine === added.a.machine)) > MAX_REFUSALS)
      this.problem = `No room for more refusals of ${added.a.machine}. Disable it, or lift some.`;
    else if (added && size(next[list]) > MAX_DECISIONS)
      this.problem = `No room left. ${list === "refusals" ? "Lift refusals" : "Revoke permissions"} first.`;
    else
      try {
        await this.store.set(list, next[list]);
      } catch (error) {
        this.problem = `Corgi could not save this (${error.message}).`;
      }
    if (this.problem) return false;
    this.saved = next;
    this.index();
    return true;
  }
  sessions() {
    return [...this.machines.values()].flatMap(m => (m.sessions ?? []).map(s => ({ machine: m.name, ...s })));
  }
  notes(name) {
    const m = this.machines.get(name),
      notes = [];
    if (!m) return notes;
    if (m.connected && !m.corgi) notes.push("Corgi is not running there");
    if (this.journal.isFull(name)) notes.push("too many messages this week, new ones wait");
    else if (m.held && m.messages.size >= MAX_WAITING) notes.push("too many waiting messages");
    if (this.journal.failing) notes.push(`nothing is delivered, the journal cannot be written (${this.journal.failing})`);
    return notes;
  }

  // Work

  all() {
    return [...this.machines.values()].flatMap(m => [...m.messages.values()]).sort((a, b) => a.order - b.order);
  }
  session(party) {
    return this.machines.get(party.machine)?.sessions?.find(s => s.pane === party.pane) ?? null;
  }
  changed() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.work();
      this.onChange();
    });
  }
  tick() {
    if (this.journal.failing && this.clock.now() >= (this.nextCheck ?? 0)) {
      this.nextCheck = this.clock.now() + MINUTE;
      this.journal.check();
    }
    this.endDecisions();
    this.changed();
  }
  work() {
    const taken = new Set(),
      full = new Set();
    for (const message of this.all()) if (message.delivering) taken.add(this.queue(message));
    for (const message of this.all()) {
      if (message.delivering) continue;
      const verdict = this.judge(message);
      if (verdict.final) {
        this.finish(message, verdict.final, verdict.reason);
        continue;
      }
      if (message.told !== verdict.state || message.reason !== verdict.reason) {
        message.told = verdict.state;
        message.reason = verdict.reason;
        this.tell(message.machine, message.id, verdict.state, verdict.reason);
      }
      if (!verdict.ready) continue;
      // In order: the first one holds back the rest from the same machine.
      const queue = this.queue(message);
      if (taken.has(queue)) continue;
      taken.add(queue);
      if (message.after > this.clock.now() || full.has(message.machine)) continue;
      if (this.overLimit(this.machines.get(message.machine))) full.add(message.machine);
      else void this.deliver(message);
    }
    for (const m of this.machines.values()) this.sendDirectory(m);
  }
  queue(message) {
    return `${message.machine} ${partyKey(message.to)}`;
  }
  /** What should happen to a message now. */
  judge(message) {
    const now = this.clock.now(),
      { from, to } = message;
    const wait = reason => ({ state: "waiting", reason });
    if (message.sent + KEEP < now) return { final: "expired", reason: "not delivered within seven days" };
    if (message.sent > now + DAY) return { final: "failed", reason: "the clock of the sending machine is wrong" };
    if (to.machine === from.machine) return { final: "failed", reason: "that session is on the same machine" };
    const machine = this.machines.get(to.machine);
    if (!machine) return { final: "failed", reason: `messaging is not enabled for ${to.machine || "that machine"}` };
    if (!machine.connected || !machine.sessions) {
      message.missingSince = null;
      return wait(machine.connected ? `Corgi is not running on ${to.machine}` : `${to.machine} is not connected`);
    }
    const session = this.session(to);
    if (!session) {
      message.missingSince ??= now;
      if (now - message.missingSince < MISSING_TARGET) return wait("");
      return { final: "failed", reason: `there is no session in pane ${to.pane} on ${to.machine}` };
    }
    message.missingSince = null;
    // A new agent, or one whose hooks don't reach Corgi. A permission belongs to
    // a conversation, so there is nothing yet that the user could allow.
    if (!session.conversation)
      return wait(`Corgi does not know the conversation in pane ${to.pane}, it needs a first prompt or a new pane`);
    if (!to.conversation) {
      to.conversation = session.conversation;
      message.pair = pairKey(from, to);
    }
    if (to.conversation !== session.conversation) return { final: "failed", reason: "that session has ended" };
    if (this.refused.has(message.pair)) return { final: "refused", reason: "refused by the user" };
    if (!this.allowed(message)) return { state: "waiting-for-permission", reason: "" };
    // Its text can only come from its machine, and a prompt has to be answered first.
    const ready = this.machines.get(from.machine)?.connected && session.state !== "blocked";
    return { state: "waiting", reason: "", ready };
  }
  allowed({ from, to, pair }) {
    return (
      this.pairs.has(pair) ||
      !!this.machinePermission(from.machine, to) ||
      // An answer to somebody who wrote under a permission for their machine.
      (!!this.machinePermission(to.machine, from) &&
        this.journal.hasContact(to.machine, to.conversation, partyKey(from)))
    );
  }
  machinePermission(machine, target) {
    return this.wholes.get(`${machine} ${partyKey(target)}`) ?? null;
  }
  /** How many sessions of a machine stay refused for a target. */
  refusalsFor(machine, target) {
    const key = partyKey(target);
    return this.saved.refusals.filter(
      r => (partyKey(r.a) === key && r.b.machine === machine) || (partyKey(r.b) === key && r.a.machine === machine),
    ).length;
  }
  overLimit(m) {
    const since = this.clock.now() - MINUTE;
    m.recent = m.recent.filter(at => at > since);
    return m.recent.length + m.starting >= PER_MINUTE;
  }
  async deliver(message) {
    const m = this.machines.get(message.machine);
    message.delivering = true;
    m.starting++;
    try {
      const text = await this.fetch(message);
      if (text !== null) await this.alone(partyKey(message.to), () => this.attempt(message, m, text));
    } catch (error) {
      // Only before the journal says "delivering"; see attempt().
      this.later(message, MINUTE);
      console.error("cross-messages:", error.message);
    } finally {
      m.starting--;
      message.delivering = false;
      this.changed();
    }
  }
  /** One delivery at a time per target, whichever machine it comes from. */
  async alone(target, run) {
    const before = this.locks.get(target),
      mine = (before ?? Promise.resolve()).then(run),
      end = mine.catch(() => {});
    this.locks.set(target, end);
    try {
      return await mine;
    } finally {
      if (this.locks.get(target) === end) this.locks.delete(target);
    }
  }
  /** Tries again after `ms`, and after longer each time, up to five minutes. */
  later(message, ms) {
    const now = this.clock.now();
    message.after = now + Math.max(ms, Math.min(5 * MINUTE, ms * 2 ** message.tries++));
    message.soonest = now + 2 * SECOND;
  }
  /** The text, if it is the one that was announced: the user decided on the
   * start of it and on its length. */
  async fetch(message) {
    const answer = this.expect("text", message.machine, message.id, FETCH);
    this.link(message.machine)?.send({ t: "fetch", id: message.id });
    const text = (await answer)?.text;
    if (text === undefined) {
      this.later(message, 15 * SECOND);
      return null;
    }
    if (typeof text === "string" && createHash("sha256").update(text).digest("hex") === message.sha256) {
      const all = [...text];
      if (all.length === message.chars && all.slice(0, PREVIEW).join("") === message.preview) return text;
    }
    this.finish(message, "failed", "the text differs from what was announced");
    return null;
  }
  async attempt(message, m, text) {
    // Much can have happened while the text was on its way.
    if (!this.machines.get(message.machine)?.messages.has(message.id) || !this.judge(message).ready) return;
    const known = this.journal.get(message.machine, message.id);
    if (known) {
      m.messages.delete(message.id);
      return this.tell(message.machine, message.id, known.state, known.reason ?? "");
    }
    const { from, to } = message,
      home = to.machine === this.homeName;
    const rendered = render({ ...from, text }, home ? "home" : "remote");
    if (size(rendered) > MAX_RENDERED) return this.finish(message, "failed", this.explain("TextTooLong"));
    try {
      this.journal.append(this.entry(message, "delivering"));
    } catch {
      message.after = this.clock.now() + MINUTE;
      return;
    }
    const started = this.clock.now();
    m.recent.push(started);
    let error = "";
    if (home) {
      try {
        await this.deliverHome(to.pane, rendered);
      } catch (failure) {
        error = failure.message || "DeliveryUnknown";
      }
    } else {
      const result = this.expect("result", to.machine, message.id, RESULT);
      const frame = { t: "deliver", id: message.id, conversation: to.conversation, text: rendered };
      if (!this.link(to.machine)?.send(frame)) error = "AgentBusy";
      else {
        const outcome = await result;
        if (outcome?.ok !== true) error = typeof outcome?.error === "string" && outcome.error ? outcome.error : "DeliveryUnknown";
      }
      this.waits.get(`result ${to.machine} ${message.id}`)?.done(null);
    }
    if (!error) this.arrived(message, "delivered");
    else if (LATER.has(error)) {
      // Corgi sent nothing.
      m.recent.splice(m.recent.indexOf(started), 1);
      this.record(message, "waiting", "");
      this.later(message, (home ? 15 : 30) * SECOND);
    } else if (NEVER.has(error)) this.finish(message, "failed", this.explain(error));
    else this.arrived(message, "unknown");
  }
  /** It arrived, or may have: the receiver may answer the sender. */
  arrived(message, state) {
    const { from, to } = message;
    if (this.machinePermission(from.machine, to))
      try {
        this.journal.addContact(from.machine, from.conversation, partyKey(to));
      } catch {
        // The journal says so itself, and an answer then asks the user.
      }
    this.finish(message, state, "");
  }
  explain(error) {
    if (error === "NoAgent") return "that session has ended";
    if (error === "TextTooLong") return "the text is too large";
    return `Corgi says ${error}`;
  }
  /** Waits for a frame of type `t` about a message; null when none comes. */
  expect(t, machine, id, ms) {
    const key = `${t} ${machine} ${id}`;
    return new Promise(resolve => {
      const done = value => {
        cancel();
        this.waits.delete(key);
        resolve(value);
      };
      const cancel = this.clock.after(ms, () => done(null));
      this.waits.set(key, { machine, done });
    });
  }
  entry(message, state, reason = "") {
    return { machine: message.machine, id: message.id, from: message.from, to: message.to, sent: message.sent, at: this.clock.now(), state, reason };
  }
  record(message, state, reason) {
    const entry = this.entry(message, state, reason);
    try {
      this.journal.append(entry);
    } catch {
      // In memory it still prevents a second delivery. After a restart, the
      // line "delivering" makes the outcome unknown.
      this.journal.remember(entry);
    }
  }
  finish(message, state, reason) {
    this.record(message, state, reason);
    this.errors.delete(`${message.machine}/${message.id}`);
    this.machines.get(message.machine)?.messages.delete(message.id);
    this.tell(message.machine, message.id, state, reason);
  }
  tell(machine, id, state, reason) {
    this.link(machine)?.send({ t: "state", id, state, reason });
  }
  sendDirectory(m) {
    if (m.name === this.homeName || !m.connected) return;
    const sessions = this.sessions()
      .filter(s => s.machine !== m.name)
      .map(({ machine, pane, name, state, conversation }) => ({ machine, pane, name, state: conversation ? state : "unreachable" }));
    while (size(sessions) > MAX_DIRECTORY) sessions.length = Math.floor(sessions.length * 0.9);
    const next = JSON.stringify(sessions);
    if (next === m.directory) return;
    // Names and addresses matter soon. States change all the time.
    const shape = JSON.stringify(sessions.map(s => [s.machine, s.pane, s.name])),
      wait = m.directoryAt + (shape === m.shape ? 15 : 2) * SECOND - this.clock.now();
    if (wait > 0) {
      if (m.directoryTimer && m.directoryTimer.at <= this.clock.now() + wait) return;
      m.directoryTimer?.cancel();
      const cancel = this.clock.after(wait, () => {
        m.directoryTimer = null;
        this.sendDirectory(m);
      });
      m.directoryTimer = { at: this.clock.now() + wait, cancel };
      return;
    }
    if (!this.link(m.name)?.send({ t: "directory", sessions })) return;
    m.directory = next;
    m.shape = shape;
    m.directoryAt = this.clock.now();
  }
  /** Ends permissions and refusals whose conversation is gone for good. */
  endDecisions() {
    const now = this.clock.now(),
      seen = new Set();
    const ended = party => {
      const key = partyKey(party),
        sessions = this.machines.get(party.machine)?.sessions;
      if (seen.has(key)) return now - (this.missing.get(key) ?? now) >= MISSING_CONVERSATION;
      seen.add(key);
      if (!sessions || sessions.some(s => s.conversation === party.conversation)) {
        this.missing.delete(key);
        return false;
      }
      if (!this.missing.has(key)) this.missing.set(key, now);
      return now - this.missing.get(key) >= MISSING_CONVERSATION;
    };
    for (const list of ["permissions", "refusals"]) {
      const stays = e => !(e.kind === "machine" ? [e.target] : [e.a, e.b]).map(ended).includes(true);
      const gone = this.saved[list].filter(e => !stays(e)).map(e => e.id);
      if (gone.length)
        void this.decide(() => this.save({ ...this.saved, [list]: this.saved[list].filter(e => !gone.includes(e.id)) }, list));
    }
    for (const key of this.missing.keys()) if (!seen.has(key)) this.missing.delete(key);
  }
  compact() {
    this.journal.compact(c => this.saved.permissions.some(p => p.kind === "machine" && p.machine === c.machine && partyKey(p.target) === c.to));
  }
}

export const createRouter = options => new Router(options);
