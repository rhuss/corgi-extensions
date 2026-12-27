# Research: Messages Between Sessions on Different Machines

**Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

"Checked" means read in the source of the installed Corgi build (`corgi-debaser`, commit 69de4345) or tried on this Mac and both remote machines. All probes were read-only.

## R1: Where the parts run

**Decision**: One Trick on the home machine, `tricks/cross-messages`. One Python file, `corgi-msg`, on each remote machine. It is the command agents call, and the Trick runs the same file as `corgi-msg serve` at the far end of its SSH connection.

**Rationale**: Checked: both machines have Python 3.14 on the PATH of a non-interactive SSH command. `corgi`, `bun` and `inotifywait` are not on that PATH. A single file with only the standard library needs no installation of its own, and nothing runs once the connection is gone (C-005).

**Alternatives considered**: Shell script (JSON and locking are error-prone). Node (present on both, but adds nothing and is less common on servers). `corgi __trick` as a JavaScript runtime (internal and undocumented).

## R2: How the command reaches a remote machine

**Decision**: The Trick installs it. On each connection it sends `corgi-msg` and its hash. A short bootstrap writes `~/.local/bin/corgi-msg` when the hash differs, then starts it. It refuses to replace a file that lacks the marker line of this project. Installation and installed file use `/usr/bin/python3` if that is 3.9 or later (not on a Mac), otherwise `python3` from the PATH, because `python3` on the PATH can be a shim: on tower, mise installed another Python and created a `.venv` when `corgi-msg` was used in a project folder.

**Rationale**: Both sides always have the same version, and a redeployed sandbox repairs itself. The one documented step per machine (SC-007) is then installing the agent skill there. The bootstrap reads from file descriptor 0 without buffering, so no protocol bytes are lost when it replaces itself with `serve`.

**Alternatives considered**: Part of the sandbox image (versions drift, needs a rebuild). Copying by hand (a second step per update).

## R3: SSH connection

**Decision**: One `ssh` process per enabled machine, using target, executable and socket path from Corgi's `remote/machines.json`. It uses Corgi's shared login when one exists (`-S <Corgi's path>`) and never becomes the shared login itself (`ControlMaster=no`). `BatchMode=yes` and `StrictHostKeyChecking=yes` always.

**Rationale**: Checked in a Trick-like environment without `SSH_AUTH_SOCK`: the shared and a separate connection both work for tower and laptop. The shared one is what makes `corgi machine reconnect` useful to this feature (FR-030), and it needs one process less for tower, whose separate connection starts a proxy command. `ControlMaster=auto` is ruled out: Corgi kills a Trick's process group on every reload, which would also cut the viewer's connections.

The path is `/tmp/corgi-mux-<uid>/<key>-%C`, with `key` as the first 20 hex digits of SHA-256 over Corgi's state folder, a zero byte and the SSH target. It is internal to Corgi. If it changes, `ssh` finds no shared login and opens its own connection.

**Known limit**: `BatchMode` suppresses prompts from `ssh`, but not a dialog that 1Password opens for a signature. This can affect laptop when 1Password is locked and no shared login exists. The five-minute wait limits it to one dialog per attempt. Quickstart scenario 9 tests it.

**Alternatives considered**: `corgi --machine NAME` (runs only Corgi commands). Own connection only (ignores a login made with Corgi).

## R4: Finding new messages without starting processes

**Decision**: `serve` looks into its outbox folder once per second from its own process and reports new messages as JSON lines. The home machine sends a ping every 30 seconds.

**Rationale**: No process starts (C-004) and one folder listing per second costs next to nothing. The one second leaves ample room for the 10 seconds of SC-001. The ping proves that the home machine is there, so `serve` records it as "last collected" for FR-028. If either side hears nothing for 90 seconds, it closes the connection.

**Alternatives considered**: `inotify` (not in Python's standard library). A new SSH command per check (ruled out by C-004 and the CPU limit).

## R5: Delivery and "at most once"

**Decision**: The home machine alone decides, and writes to a journal before and after each delivery.

- To a home session: `corgi.message(pane, text)` in the Trick.
- To a remote session: a `deliver` frame to that machine, where `serve` runs `corgi message PROVIDER:SESSION --stdin`.

| Result | Meaning |
|---|---|
| Success | delivered |
| `AgentBlocked`, `AgentBusy` | not delivered, wait and try again |
| `AgentNotRunning` while the pane still has the same conversation (hibernated) | not delivered, wait |
| `NoAgent`, `AgentNotRunning` otherwise, `AmbiguousAgent`, `PasteUnsupported`, `TextTooLong`, `InvalidMessage` | failed |
| Anything else, `DeliveryUnknown`, lost connection or restart after "delivering" was written | unknown, never sent again |

**Rationale**: Checked: `agent_message.ts` raises the errors in the first groups before it sends anything. Addressing a remote session by conversation makes Corgi itself refuse when another conversation has taken over the pane. `corgi.message` accepts only a pane, so the Trick compares the conversation with the latest snapshot immediately before the call. Starting `corgi message` as a process on the home machine is ruled out by the 10% CPU limit.

A blocked target is tried again when its state changes, and every 15 seconds on the home machine or 30 seconds on a remote one, because a draft in the input line does not change the state.

**Alternatives considered**: Asking the target machine for the outcome after a lost connection (a second journal, for a rare case the spec allows to be "unknown").

## R6: Where data lives

**Decision**: Message texts wait only on the sending machine. The home machine fetches a text when it is about to deliver it and keeps it in memory only.

- **Trick's saved values** (`corgi.set`): machine settings, permissions, refusals. Only what the user decides, never something a remote machine can make longer.
- **Journal** on the home machine, `~/.local/state/corgi-msg/home/<runtime>/journal.jsonl`: message identifiers, outcomes and contacts, no texts.
- **Remote machine**, `~/.local/state/corgi-msg/` with mode 0700: outbox, statuses, session list, last contact.

**Rationale**: Checked: Corgi limits a Trick's saved values to 64 KiB in total, which is enough for settings but not for a week of identifiers. Corgi writes them atomically and flushes them to disk. Fetching late keeps memory low and means there is only one stored text to delete (FR-035). The announcement carries the hash of the text, so the text the user saw on the card is the one that gets delivered.

An entry leaves the journal seven days after the later of "sent" and "outcome final". A message announced again after that is older than seven days by its own date and expires, so it can't be delivered a second time.

## R7: Who is a conversation

**Decision**: `provider:session` from Corgi, together with the machine name. `corgi-msg send` looks up its own conversation from `$CORGI_PANE` through `corgi list --json`. A permission ends when its conversation has been missing for ten minutes from a machine that is connected and has sent its session list.

**Rationale**: `/clear` creates a new conversation ID, so an old permission no longer matches, as the spec demands. Ten minutes bridge a restart of Corgi, during which panes come back one by one. Time without a connection does not count.

`serve` keeps `corgi watch --json` running as a change signal, since that output has no conversation IDs, and then reads `corgi list --json`, at most every five seconds.

## R8: What the user sees, and a conflict with FR-033

**Decision**: Three places, described in [contracts/ui.md](contracts/ui.md): a title item `⇄`, cards in the pane area, and buttons on a home session's popover card.

**Conflict**: Checked in `controller.ts` (lines 1084 and 13690): the viewer draws only the cards of the machine whose workspace is shown. A card from the home machine is therefore visible in every workspace **of the home machine**, but not while the user looks at a workspace on tower. Only the title item is visible everywhere. The original wording of FR-033 can't be met without changing Corgi (C-001).

**Resolution**: At first, the title item showed the number of waiting questions, and a click switched the viewer to the home machine. On 2026-12-25, title items got a card of their own (second commit in tals/corgi#198), which Corgi shows on every machine. The Trick uses only that card now, and FR-033 holds as it was first meant.

**Alternatives considered**: A second Trick on each remote machine that draws the card there (a remote machine would then take part in the decision, which FR-023 rules out). A change to Corgi (C-001).

## R9: Size limit

**Decision**: 60 KiB for the quoted text in JSON form, computed by `corgi-msg send`. The error names the actual size and the limit. Plain text of 28,000 ASCII characters always fits.

**Rationale**: Checked: Corgi rejects a text above 63 KiB in JSON form. Origin and reply command need less than 1 KiB, the rest is reserve.

## R10: Protection against hostile content

**Decision**:

- Every line of the text gets the prefix `> `. Origin and reply command have none, so a text cannot imitate them (FR-014).
- Control characters other than line break and tab are removed, since the text may be typed into a terminal.
- Names reported by a remote machine become one line of at most 60 characters and are escaped before drawing.
- Provider, conversation ID and machine name must match strict patterns, because they appear in a command that an agent runs.
- A line above 128 KiB closes the connection. More than 500 waiting messages per machine are left in the outbox and announced again later.

## R11: Refusal against a permission for a whole machine

**Decision**: The refusal wins until the user lifts it. The card for allowing a machine says how many of its sessions are refused for that target.

**Rationale**: It is the more specific decision, and the safe one. The spec left this open.

## R12: Resource limits

**Decision**: At most three enabled machines at the same time.

**Rationale**: Corgi allows eight processes. A separate connection can need two (`ssh` and its proxy command), so three machines and the Trick itself make seven. The test on 2026-12-24 with two connections used about 35 MiB and four processes. 100 messages at once are held back by the limit of 20 per minute, and only announcements are kept in memory.

## R13: Home machine's name

**Decision**: The short host name in lower case (`mini`), stored on first start. If a registered machine has the same name, the Trick appends `-home`.

**Rationale**: It is the name the user already uses, and it stays stable when the host name changes on another network.
