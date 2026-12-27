# Implementation Plan: Messages Between Sessions on Different Machines

**Branch**: `001-cross-machine-messages` | **Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-cross-machine-messages/spec.md`

## Summary

Sessions on a remote machine leave messages in a folder with a small command, `corgi-msg`. A Trick on the home machine holds one SSH connection per enabled machine, collects the messages, checks permission, adds the origin and delivers them. The home machine makes every decision and records each delivery before it happens, so that no message is delivered twice. The Trick installs `corgi-msg` on the remote machine itself.

## Technical Context

**Language/Version**: JavaScript modules for the Trick (runs in Corgi's bundled Bun, tests in Node 22 or later). Python 3.9 or later for `corgi-msg`.

**Primary Dependencies**: None to install. Corgi's Trick API including title items, `corgi message`, `corgi list --json`, `corgi watch --json`, OpenSSH.

**Storage**: Corgi's saved values for a Trick (settings, permissions, refusals). JSON files under `~/.local/state/corgi-msg/` (journal on the home machine; outbox and statuses on remote machines).

**Testing**: `node --test` and Python `unittest`, as for the existing Trick and adapter. One test connects both parts without SSH.

**Target Platform**: Home machine: macOS or Linux with a Corgi build that has Tricks. Remote machines: Linux or macOS with Corgi and Python 3.

**Project Type**: Corgi extension (Trick, command-line tool, agent skill)

**Performance Goals**: 95% of messages delivered within 10 seconds (SC-001)

**Constraints**: 128 MiB, eight processes and 10% of one CPU core for the Trick including `ssh`. Five seconds per callback. 64 KiB for saved values and for drawings. No change to Corgi.

**Scale/Scope**: Up to three enabled machines, dozens of sessions, 20 messages per minute and machine

## Global Constraints

These apply to every task. Values are from spec.md.

- No change to Corgi (C-001). The home machine opens every connection, remote machines get no listener (C-002).
- Trick with its connections: 128 MiB of memory, eight processes, 10% of one CPU core (C-003). No new processes at short intervals to check for messages (C-004).
- Each message is delivered at most once. With an unknown outcome it is not sent again (FR-007).
- At most 20 messages per minute from one machine (FR-025).
- Messages expire after seven days (FR-010). Statuses are kept for seven days after the outcome is final (FR-035).
- Texts are deleted when the outcome is final. Logs contain no texts (FR-035).
- "Not collected" is reported after more than two minutes (FR-028). At least five minutes between automatic attempts after a failed login (FR-030).
- Only the user grants permissions, in Corgi's interface (FR-031). Settings, permissions and decisions are on the home machine only (FR-023).
- Python 3.9 or later with the standard library only. No packages for the Trick.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template, so there are no ratified principles to check. The constraints of the spec serve as gates instead.

| Gate | Before research | After design |
|---|---|---|
| C-001 No change to Corgi | Pass | Pass. FR-033 had to be corrected for it (research R8) |
| C-002 Home machine opens every connection | Pass | Pass |
| C-003 Within Corgi's limits | Pass, measured idle | Pass by design (research R12), load test in quickstart |
| C-004 No repeated process starts | Pass | Pass (research R4) |
| C-005 Few parts | Pass | Pass. One Trick, one file per remote machine, nothing without a connection |

## Project Structure

### Documentation (this feature)

```text
specs/001-cross-machine-messages/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── command.md       # corgi-msg, notices, delivered text
│   ├── modules.md       # functions and data between the modules
│   ├── protocol.md      # Trick to corgi-msg serve
│   └── ui.md            # title item, card, panel, popover
└── tasks.md             # created by /speckit-tasks
```

### Source Code (repository root)

```text
tricks/cross-messages/
├── trick.toml
├── main.mjs             # register(): connects the parts to Corgi
├── link.mjs             # one SSH connection: start, frames, waiting times
├── router.mjs           # decisions, queues, rate limit, delivery
├── journal.mjs          # journal file on the home machine
├── format.mjs           # origin, quoting, reply command, cleaning of names
├── ui.mjs               # title item, card, panel, popover
├── corgi-msg            # Python: send, list, status, serve
├── README.md
├── format.test.mjs
├── journal.test.mjs
├── router.test.mjs
├── ui.test.mjs
├── security.test.mjs    # hostile input from a remote machine
├── cleaning.json        # examples for cleaning texts, for both test suites
├── testing.mjs          # fake Corgi, clock and home folder for the tests
├── link.test.mjs        # with the real corgi-msg serve, without SSH
└── test_corgi_msg.py

skills/corgi-messages/
└── SKILL.md             # for agents: send, list, status, no granting of permissions

skills/corgi-recall/
└── SKILL.md             # changed: reply address across machines (FR-016)

README.md                # changed: Trick and skill added
.claude-plugin/          # changed: description and version
```

**Structure Decision**: Everything that has to match in version is in one Trick folder, including the Python file that the Trick installs. Each module has one task and can be tested without Corgi: `router.mjs` gets clock, journal, delivery and links passed in.

## Design Notes

- **Errors stop a Trick.** Corgi ends a Trick on any uncaught exception and does not start it again. Timers, stream handlers and button callbacks therefore catch their errors and turn them into a connection state or a message outcome. Only errors in `register` may end it.
- **Delivery runs outside callbacks.** `corgi.message` can take up to 30 seconds. Queues run from timers, so a slow delivery never uses up the five seconds of a callback.
- **Reload is normal.** Saving a file restarts the Trick and kills its `ssh` processes. Reconnecting and the journal cover this. A change to `corgi-msg` needs `corgi tricks reload`, since Corgi does not watch files without a known extension.
- **`corgi-recall`.** For a target on another machine it uses `corgi --machine NAME list --json` and writes `Reply with: ~/.local/bin/corgi-msg send HOME:PANE --stdin`. The Trick writes the home machine's name and the enabled machines to `~/.local/state/corgi-msg/home.json` for it. If the target machine is not enabled, the handover says that the receiver should answer to the user.

## Review Focus

Cases that the spec implies but does not name. Each has a test in the task given.

| Case | Expected | Task |
|---|---|---|
| Clocks differ by an hour | no effect | T018 |
| `sent` more than a day in the future | `failed` ("clock") | T018 |
| Home journal cannot be written | nothing is delivered, messages wait, panel says why | T018 |
| Damaged outbox file | `failed` ("damaged"), other messages continue | T017 |
| Disk full in `send` or `serve` | exit code 8 without a partial file; status is repeated later | T017 |
| Text is not UTF-8 | exit code 3 | T017 |
| Corgi not running on a remote machine | collecting continues, messages to it wait, panel says why | T007, T045 |
| Storage for permissions full | decision not taken, card says why | T027 |
| Machine disabled while offline | learns of it at the next connection | T007 |
| Remote machine floods the journal | its messages wait, other machines continue | T018 |

## Risks

| Risk | Handling |
|---|---|
| 1Password shows a dialog although `ssh` must not ask | Prefer Corgi's shared login, five-minute wait, quickstart scenario 9 |
| CPU limit when many messages arrive | Rate limit, late fetching of texts, load test before release |
| Path of the shared login is internal to Corgi | Falls back to an own connection |
| Upstream Tricks change before they are merged | All calls to Corgi are in `main.mjs` and `ui.mjs` |

## Complexity Tracking

No violations.
