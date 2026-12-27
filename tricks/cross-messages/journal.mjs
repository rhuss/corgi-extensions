// What happened to each message, on disk before and after every delivery, so
// that a restart never delivers one twice. Holds no texts and no names.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isConversation, isMachineName, isPane } from "./format.mjs";

export const DAY = 24 * 60 * 60 * 1000;
export const KEEP = 7 * DAY;
export const MAX_ENTRIES = 10_000;
export const MAX_CONTACTS = 1_000;

// Only checked values, so a remote machine can put no text here and no line
// can become long.
const party = p => ({
  ...(isMachineName(p?.machine) ? { machine: p.machine } : {}),
  pane: isPane(p?.pane) ? p.pane : 0,
  conversation: isConversation(p?.conversation) ? p.conversation : "",
});
const clean = e => ({
  machine: e.machine,
  id: e.id,
  from: party(e.from),
  to: party(e.to),
  sent: e.sent,
  at: e.at,
  state: e.state,
  ...(typeof e.reason === "string" && e.reason ? { reason: e.reason.slice(0, 200) } : {}),
});
const contactKey = c => `${c.machine} ${c.from} ${c.to}`;

class Journal {
  constructor(folder, clock) {
    this.file = join(folder, "journal.jsonl");
    this.clock = clock;
    this.machines = new Map();
    this.contacts = new Map();
    this.folder = folder;
    /** Why nothing can be written, or "". */
    this.failing = "";
    this.loaded = false;
    this.check();
  }
  /** Opens the journal, or finds out whether a failed one works again. Until
   * it could be read, nobody knows what was delivered, so nothing may be. */
  check() {
    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      if (!this.loaded) this.load();
      this.loaded = true;
      this.compact(() => true);
      this.failing = "";
    } catch (error) {
      this.failing = error.code ?? error.message;
    }
  }
  load() {
    let source = "";
    try {
      source = readFileSync(this.file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    for (const line of source.split("\n")) {
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        continue; // Empty, or cut off by a crash.
      }
      if (value?.kind === "contact") this.contacts.set(contactKey(value), value);
      else if (value?.id && value.machine) this.remember(value);
    }
    // Nobody knows whether these arrived.
    for (const entries of this.machines.values())
      for (const [id, entry] of entries) if (entry.state === "delivering") entries.set(id, { ...entry, state: "unknown" });
  }
  get(machine, id) {
    return this.machines.get(machine)?.get(id) ?? null;
  }
  /** Keeps an entry in memory only, when it can't be written. */
  remember(entry) {
    let entries = this.machines.get(entry.machine);
    if (!entries) this.machines.set(entry.machine, (entries = new Map()));
    // "waiting" takes back a delivery that Corgi refused before it began.
    if (entry.state === "waiting") entries.delete(entry.id);
    else entries.set(entry.id, clean(entry));
  }
  append(entry) {
    this.write(clean(entry));
    this.remember(entry);
  }
  write(value) {
    if (!this.loaded) throw Error("the journal cannot be read");
    let fd = null;
    try {
      fd = openSync(this.file, "a", 0o600);
      // After a failed write, a line may lack its end: start on a new one.
      // writeFileSync writes everything or throws; writeSync may write less.
      writeFileSync(fd, (this.torn ? "\n" : "") + JSON.stringify(value) + "\n");
      fsyncSync(fd);
      this.torn = false;
      this.failing = "";
    } catch (error) {
      this.torn = true;
      this.failing = error.code ?? error.message;
      throw error;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  addContact(machine, from, to) {
    const contact = { kind: "contact", machine, from, to, at: this.clock.now() },
      key = contactKey(contact);
    if (this.contacts.has(key)) return;
    this.write(contact);
    const same = [...this.contacts].filter(([, c]) => c.machine === machine && c.to === to);
    if (same.length >= MAX_CONTACTS) this.contacts.delete(same[0][0]);
    this.contacts.set(key, contact);
  }
  hasContact(machine, from, to) {
    return this.contacts.has(contactKey({ machine, from, to }));
  }
  deliveredSince(machine, time) {
    return [...(this.machines.get(machine)?.values() ?? [])]
      .filter(e => (e.state === "delivered" || e.state === "unknown") && e.at > time)
      .map(e => e.at)
      .sort((a, b) => a - b);
  }
  isFull(machine) {
    return (this.machines.get(machine)?.size ?? 0) >= MAX_ENTRIES;
  }
  compact(keepContact) {
    const now = this.clock.now();
    for (const [machine, entries] of this.machines) {
      for (const [id, e] of entries)
        if (e.state !== "delivering" && Math.max(e.sent, e.at) + KEEP < now) entries.delete(id);
      if (!entries.size) this.machines.delete(machine);
    }
    for (const [key, contact] of this.contacts) if (!keepContact(contact)) this.contacts.delete(key);
    const all = [...this.contacts.values(), ...[...this.machines.values()].flatMap(entries => [...entries.values()])];
    const next = `${this.file}.new`,
      fd = openSync(next, "w", 0o600);
    try {
      writeFileSync(fd, all.map(value => JSON.stringify(value) + "\n").join(""));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(next, this.file);
    this.torn = false;
  }
}

export const openJournal = (folder, clock) => new Journal(folder, clock);
