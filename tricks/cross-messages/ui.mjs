// What the user sees and decides: the symbol in the title row with its card,
// and lines on the popover card of each session. Nothing else can grant a
// permission.
//
// Corgi draws the frame of the card, opens and closes it, and handles its keys.
// It shows the card on every machine, so a question reaches the user anywhere.
import { createHash } from "node:crypto";
import { cardText, isConversation } from "./format.mjs";

export const MAX_MACHINES = 3;
// One cell: Corgi leaves out a wider symbol when the title row is short.
export const SYMBOL = "⇄";
// A card has room for 72 cells and 20 lines, and at most 256 parts. All pages
// have the same width, so that nothing jumps when the user changes the page.
const WIDTH = 64,
  PARTS = 256,
  TEXT_ROWS = 8;
/** How many parts of a card an element takes. */
const parts = node => 1 + (node.children ?? []).reduce((n, child) => n + parts(child), 0);

// Corgi shortens what is too wide. The card has to say itself that a text is
// cut, so everything counts as two cells unless it surely takes one.
const NARROW = /[\u0020-\u052f\u0590-\u06ff\u1e00-\u1fff\u2010-\u2027\u2030-\u205e\u20a0-\u20bf\u2190-\u21ff\u2500-\u257f\u25cb\u25cf\u2713]/;
export const cells = text => [...text].reduce((n, c) => n + (NARROW.test(c) ? 1 : 2), 0);
function cut(text, width) {
  if (cells(text) <= width) return text;
  let result = "";
  for (const c of text) {
    if (cells(result + c) > width - 1) break;
    result += c;
  }
  return `${result}…`;
}
/** Exactly `width` cells, so that columns stay in place. */
const fit = (text, width) => {
  const short = cut(text, width);
  return short + " ".repeat(width - cells(short));
};
function wrap(text, width, rows) {
  const lines = [""];
  for (const word of text.split(" ")) {
    const line = lines.at(-1);
    if (cells(line ? `${line} ${word}` : word) <= width) {
      lines[lines.length - 1] = line ? `${line} ${word}` : word;
      continue;
    }
    if (line) lines.push("");
    for (const c of word) {
      if (cells(lines.at(-1) + c) > width) lines.push("");
      lines[lines.length - 1] += c;
    }
  }
  return { lines: lines.slice(0, rows), cut: lines.length > rows };
}
/** Names a button, so that the focus stays on it when rows come and go. */
function slot(kind, id) {
  const name = `${kind}.${id}`;
  return name.length <= 39 ? name : `${kind}.${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

// What each state of a connection looks like: label and color.
const PHASES = {
  off: ["off", "faint"],
  connecting: ["connecting", "warm"],
  collecting: ["connected", "accent"],
  retrying: ["not connected", "hot"],
  login: ["login needed", "hot"],
  "turning-off": ["turning off", "muted"],
  changed: ["not connected", "hot"],
};
const PAGES = [
  ["Machines", "machines"],
  ["Permissions", "permissions"],
  ["Allow in advance", "allow"],
];

class Ui {
  constructor({ corgi, router, machines, homeName, clock }) {
    Object.assign(this, { corgi, router, machines, homeName, clock });
    /** The page the user chose. Without one, a question comes first. */
    this.page = null;
    this.at = 0;
    this.choice = {};
    this.asked = null;
    /** Why the last click had no effect, or "". */
    this.problem = "";
    /** Opens the card for a problem that arose elsewhere. */
    this.alert = "";
    this.alerts = 0;
  }
  /** Corgi ends a Trick for good when a click fails, for example because the
   * disk is full. */
  async click(press) {
    this.problem = "";
    this.alert = "";
    try {
      if ((await press()) === false) this.problem = this.router.problem;
    } catch (error) {
      this.problem = `That did not work (${error.message}).`;
    }
    try {
      this.draw();
    } catch (error) {
      console.error("cross-messages:", error.message);
    }
  }
  go(page, choice = {}) {
    this.page = page;
    this.at = 0;
    this.choice = choice;
  }

  text(value, color = "text", bold = false) {
    const safe = this.corgi.escape(value);
    return this.corgi.ui.text(bold && value.trim() ? `**${safe}**` : safe, this.corgi.palette[color]);
  }
  /** A quiet word before a normal one, as a single part: lists get long. */
  pair(quiet, value) {
    return this.corgi.ui.text(`\`${this.corgi.escape(quiet)}\` ${this.corgi.escape(value)}`, this.corgi.palette.text);
  }
  /** `[ label ]`, with the label padded to `width` to line up with others. */
  button(label, press, name, width = 0, bold = false) {
    const padded = this.corgi.escape(fit(label, Math.max(width, cells(label))));
    return this.corgi.ui.button(bold ? `**${padded}**` : padded, () => this.click(press), { slot: name });
  }
  /** One line: parts from the left, and parts at the right edge. */
  line(left, right = []) {
    return this.corgi.ui.row(...left, ...(right.length ? [this.corgi.ui.gap(), ...right] : []));
  }

  draw() {
    const { palette, ui } = this.corgi,
      questions = this.router.questions(),
      id = questions[0]?.id ?? null;
    // A new question comes to the front, whatever the card shows.
    if (id !== this.asked) {
      if (id) {
        this.go(null);
        this.alert = "";
      }
      this.asked = id;
    }
    const all = this.machines.list(),
      active = all.filter(m => m.active);
    const trouble =
      all.some(m => m.state.phase === "changed") ||
      active.some(m => m.state.phase !== "collecting" || this.router.notes(m.name).length);
    const { title, note, lines } = questions.length && !this.page ? this.question(questions) : this.panel(questions.length);
    this.corgi.draw("title", {
      kind: "title",
      text: SYMBOL,
      color: questions.length ? palette.warm : trouble ? palette.hot : active.length ? palette.accent : palette.faint,
      card: {
        title: this.corgi.escape(title),
        note: note ? this.corgi.escape(note) : undefined,
        // Corgi opens the card once for each value. It stays set while the
        // question waits, also on other pages, or the card would close there.
        open: this.alert || (id ?? undefined),
        content: ui.column(...lines),
      },
    });
  }

  question(questions) {
    const [q] = questions,
      { ui } = this.corgi,
      { text, cut: shortened } = cardText(q.preview, q.chars),
      body = wrap(text, WIDTH, TEXT_ROWS),
      problem = q.error || this.problem;
    const width = Math.min(16, Math.max(cells(q.from.machine), cells(q.to.machine))),
      pane = "pane ".length + Math.max(String(q.from.pane).length, String(q.to.pane).length);
    const party = (label, p, note) =>
      this.line(
        [
          this.text(fit(label, 4), "faint"),
          this.text(fit(p.machine, width), "strong", true),
          this.text(fit(`pane ${p.pane}`, pane), "muted"),
          this.text(cut(p.name, WIDTH - 4 - width - pane - 3 - (note ? cells(note) + 1 : 0))),
        ],
        note ? [this.text(note, "faint")] : [],
      );
    return {
      title: "First contact",
      note: `1 of ${questions.length}`,
      lines: [
        party("From", q.from, "as reported"),
        party("To", q.to, ""),
        ui.rule(),
        ...body.lines.map(line => this.text(line)),
        ...(shortened || body.cut ? [this.text(`cut, ${q.chars.toLocaleString("en-US")} characters`, "faint")] : []),
        this.text(" ".repeat(WIDTH)), // As wide as the other pages.
        ...(problem ? [this.text(cut(problem, WIDTH), "hot")] : []),
        this.line(
          [
            this.button("Allow both directions", () => this.router.allow(q.id), "allow"),
            this.button("Refuse", () => this.router.refuse(q.id), "refuse"),
          ],
          [this.button("More", () => this.go("machines"), "more")],
        ),
      ],
    };
  }

  panel(waiting) {
    const page = this.page ?? "machines",
      { title, rows } = this[`${page}Page`](),
      problem = this.problem || this.machines.problem();
    if (this.at >= rows.length) this.at = 0;
    // Corgi scrolls a long card. Only a list with more parts than a card may
    // have is split; the rest of the page takes fewer than 24.
    let end = this.at,
      used = 24;
    const size = row => row.reduce((n, line) => n + parts(line), 0);
    while (end < rows.length && used + size(rows[end]) <= PARTS) used += size(rows[end++]);
    const next = end < rows.length ? end : 0;
    const more = this.at > 0 || end < rows.length;
    // The current page is a button too: Corgi focuses the first one when the
    // card opens, and keeps the focus on the one that was pressed.
    const tabs = [...(waiting ? [["Question", null]] : []), ...PAGES].map(([label, to]) =>
      this.button(label, () => this.go(to), slot("page", to ?? "question"), 0, to === page),
    );
    const taken = [...(waiting ? ["Question"] : []), ...PAGES.map(([label]) => label)].reduce((n, label) => n + cells(label) + 5, -1);
    return {
      title,
      note: more ? `${this.at + 1}-${end} of ${rows.length}` : "",
      lines: [
        // On top, where a long list doesn't push them out of sight. Filled up,
        // which gives all pages the same width.
        this.line([...tabs, this.text(" ".repeat(Math.max(0, WIDTH - taken - 1)))]),
        this.corgi.ui.rule(),
        ...(problem ? [this.text(cut(problem, WIDTH), "hot")] : []),
        ...rows.slice(this.at, end).flat(),
        ...(more ? [this.line([], [this.button("Next", () => void (this.at = next), "next")])] : []),
      ],
    };
  }

  machinesPage() {
    const all = this.machines.list(),
      full = this.machines.full(),
      width = Math.min(20, Math.max(0, ...all.map(m => cells(m.name))));
    const rows = all.map(m => {
      const { phase, reason, next } = m.state,
        [label, color] = PHASES[phase] ?? [phase, "muted"],
        notes = this.router.notes(m.name),
        off = phase === "off",
        changed = phase === "changed";
      const minutes = next ? Math.ceil((next - this.clock.now()) / 60_000) : 0,
        why = [reason, ...notes].filter(Boolean).join(", "),
        when = next ? `, again in ${minutes > 1 ? `${minutes} min` : "a minute"}` : "";
      const actions = [
        ...(!off && next ? [this.button("Try now", () => this.machines.retryNow(m.name), slot("try", m.name))] : []),
        ...((off || changed) && !full ? [this.button("Enable", () => this.machines.enable(m.name), slot("on", m.name), 7)] : []),
        ...(m.active || changed ? [this.button("Disable", () => this.machines.disable(m.name), slot("off", m.name), 7)] : []),
      ];
      return [
        this.line(
          [
            this.text(off ? "○" : "●", notes.length && phase === "collecting" ? "hot" : color),
            this.text(fit(m.name, width), off ? "muted" : "strong", !off),
            this.text(label, color),
          ],
          actions,
        ),
        ...(why ? [this.text(`  ${" ".repeat(width)} ${cut(why, WIDTH - width - 3 - cells(when))}${when}`, "muted")] : []),
      ];
    });
    if (!rows.length) rows.push([this.text("No other machine yet. Add one: corgi machine add", "muted")]);
    if (full) rows.push([this.text(`At most ${MAX_MACHINES} machines at the same time.`, "faint")]);
    return { title: "Messages from machines", rows };
  }

  permissionsPage() {
    // Two columns with an arrow between them, and the action at the right edge.
    const column = Math.floor((WIDTH - 12 - 3) / 2),
      all = [
        ...this.router.permissions().map(p => (p.kind === "machine" ? [{ machine: p.machine }, p.target] : [p.a, p.b])),
        ...this.router.refusals().map(r => [r.a, r.b]),
      ],
      widths = [0, 1].map(side => Math.min(10, Math.max(0, ...all.map(pair => cells(pair[side].machine)))));
    const party = (p, side) => this.pair(fit(p.machine, widths[side]), fit(p.name || "no name", column - widths[side] - 1));
    const row = (from, arrow, to, button) => [this.line([party(from, 0), arrow, party(to, 1)], [button])];
    const rows = [
      ...this.router.permissions().map(p => {
        const revoke = this.button("Revoke", () => this.router.revoke(p.id), slot("p", p.id));
        return p.kind === "machine"
          ? row({ machine: p.machine, name: "all sessions" }, this.text("→", "accent"), p.target, revoke)
          : row(p.a, this.text("↔", "accent"), p.b, revoke);
      }),
      ...this.router
        .refusals()
        .map(r => row(r.a, this.text("×", "hot"), r.b, this.button("Lift", () => this.router.lift(r.id), slot("r", r.id), 6))),
    ];
    if (!rows.length) rows.push([this.text("None yet. A first contact asks you here.", "muted")]);
    return { title: "Permissions", rows };
  }

  allowPage() {
    const { machine, target } = this.choice;
    if (!machine) {
      const active = this.machines.list().filter(m => m.active);
      const intro = [
        this.text("For runs while you are away: all sessions of one machine may", "muted"),
        this.text("write to one session, without asking you. Which machine?", "muted"),
      ];
      return {
        title: "Allow in advance",
        rows: active.length
          ? [intro, ...active.map(m => [
              this.line([this.text(cut(m.name, WIDTH - 12), "strong", true)], [this.button("Choose", () => this.go("allow", { machine: m.name }), slot("m", m.name))]),
            ])]
          : [intro, [this.text("No machine is enabled.", "muted")]],
      };
    }
    if (!target) {
      const sessions = this.router.sessions().filter(s => s.machine !== machine && isConversation(s.conversation)),
        width = Math.min(16, Math.max(0, ...sessions.map(s => cells(s.machine)))),
        pane = Math.max(0, ...sessions.map(s => String(s.pane).length));
      return {
        title: `${cut(machine, 30)} may write to`,
        rows: sessions.length
          ? sessions.map(s => [
              this.line(
                [this.pair(`${fit(s.machine, width)} ${String(s.pane).padStart(pane)}`, cut(s.name || "no name", WIDTH - width - pane - 14))],
                [this.button("Choose", () => this.go("allow", { machine, target: s }), slot("s", `${s.machine}.${s.pane}`))],
              ),
            ])
          : [[this.text("No session on another machine.", "muted")]],
      };
    }
    const refused = this.router.refusalsFor(machine, target);
    const fact = (label, value) => [this.line([this.text(fit(label, 4), "faint"), this.text(cut(value, WIDTH - 5))])];
    return {
      title: "Allow in advance?",
      rows: [
        fact("From", `${machine}, all sessions`),
        fact("To", `${target.machine}, pane ${target.pane} ${target.name}`),
        [this.text("No question for these, until that conversation ends.", "muted")],
        ...(refused ? [[this.text(`${refused} refusal${refused === 1 ? " stays" : "s stay"} in force.`, "warm")]] : []),
        [
          this.line([
            this.button(
              "Allow",
              async () => {
                const { machine: at, conversation, name } = target;
                if (!(await this.router.allowMachine(machine, { machine: at, conversation, name }))) return false;
                this.go("permissions");
              },
              "allow",
            ),
            this.button("Cancel", () => this.go("allow"), "cancel"),
          ]),
        ],
      ],
    };
  }

  popover({ agent, ui }) {
    const conversation = `${agent.provider}:${agent.session}`,
      target = { machine: this.homeName, conversation, name: agent.name },
      active = this.machines.list().filter(m => m.active);
    if (!agent.id.startsWith("pane:") || !isConversation(conversation) || !active.length) return;
    // A popover has no room for an error, so the card opens with it.
    const decide = run => async () => {
      if (await run()) return;
      this.go("permissions");
      this.alert = `problem.${++this.alerts}`;
      return false;
    };
    // One line for each, as the card is narrow. It has room for four.
    const width = Math.min(14, Math.max(...active.map(m => cells(m.name))));
    const rows = active.map(m => {
      const permission = this.router.machinePermission(m.name, target);
      return this.corgi.ui.row(
        this.text(permission ? "●" : "○", permission ? "accent" : "faint"),
        this.text("Messages from", "muted"),
        this.text(fit(m.name, width)),
        permission
          ? this.button("Revoke", decide(() => this.router.revoke(permission.id)), slot("m", m.name))
          : this.button("Allow", decide(() => this.router.allowMachine(m.name, target)), slot("m", m.name), 6),
      );
    });
    ui.append(this.corgi.ui.column(...rows));
  }
}

export const createUi = options => new Ui(options);
