---

description: "Tasks for messages between sessions on different machines"
---

# Tasks: Messages Between Sessions on Different Machines

**Input**: Design documents from `/specs/001-cross-machine-messages/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Included, because plan.md names the test files and SC-002 and SC-004 need them. Write the tests of a phase first and see them fail.

**Organization**: One phase per user story. All paths are relative to the repository root. `R1` to `R13` are the decisions in research.md.

**Interfaces**: Function names, parameters and return types between the modules are fixed in contracts/modules.md. A task implements the functions listed there for its file and uses other modules only through them.

**Global constraints**: The section of that name in plan.md applies to every task.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no open dependency)
- **[Story]**: user story from spec.md

---

## Phase 1: Setup

**Purpose**: A Trick that Corgi loads, and both test runs working

- [X] T001 Create `tricks/cross-messages/trick.toml` (`version = 1`, `id = "cross-messages"`, `entry = "main.mjs"`, one-line description) and `tricks/cross-messages/main.mjs` with an empty `register(on, corgi)`
- [X] T002 [P] Create the executable `tricks/cross-messages/corgi-msg` (Python 3.9+, standard library only) with the project's marker line on line 2, a version constant and an `argparse` skeleton for `send`, `list`, `status` and `serve`
- [X] T003 [P] Create `tricks/cross-messages/testing.mjs` with test helpers: a fake `corgi` object (`draw`, `clear`, `refresh`, `focus`, `message`, `get`, `set`, `delete`, `ui`, `palette`, `escape`), a manual clock, and a temporary home folder with a fake `corgi` executable that answers `list --json`, `watch --json` and `message` and can be told to fail with a given error name

---

## Phase 2: Foundational

**Purpose**: An enabled machine is connected, stays connected and can store messages

**CRITICAL**: No user story can start before this phase is complete

### Tests

- [X] T004 [P] Write `tricks/cross-messages/format.test.mjs`: origin, quoting of every line, reply commands for home and remote receivers as in contracts/command.md "Delivered message", a text that imitates origin and reply line, removal of control characters, one-line names, rejection of invalid machine names, providers and conversation IDs
- [X] T005 [P] Write `tricks/cross-messages/journal.test.mjs`: last line per message counts, a truncated last line is skipped, `delivering` found at start becomes `unknown`, entries are dropped after the period in R6, no field can hold a text or preview, contacts survive compaction only with their permission, `append` throws when the file cannot be written, `isFull` at the limit
- [X] T006 [P] Write `tricks/cross-messages/test_corgi_msg.py` for storage and `serve`: file modes 0700 and 0600, atomic writes, increasing `seq` with several processes at once, `hello` first, exit when input closes, after 90 seconds without a frame, and when `serve.owner` changes
- [X] T007 [P] Write `tricks/cross-messages/link.test.mjs` with the real `corgi-msg serve` as a local process: bootstrap installs the file, leaves an identical one alone, refuses a file without the marker line, no protocol byte is lost at the handover, banner output before `hello` is ignored, a line above the limit in contracts/protocol.md closes the connection, `hello` without a running Corgi keeps collecting, a machine disabled while offline receives `off` instead of `welcome` at the next connection
- [X] T008 [P] Write `tricks/cross-messages/ui.test.mjs` for title item and Machines page: looks per connection state, at most 12 lines, fourth machine cannot be enabled

### Implementation

- [X] T009 [P] Implement `tricks/cross-messages/format.mjs`: `render`, `cardText`, `cleanName`, `cleanText`, `parseAddress` and the validators for machine name, address, conversation and message identifier, each following its rule in data-model.md "Common values"
- [X] T010 [P] Implement `tricks/cross-messages/journal.mjs`: append with flush to disk, load, compact at start and daily, lookup by machine and `id`, deliveries of the last minute, contacts and limits. States follow data-model.md `JournalEntry.state`, retention follows data-model.md "Journal entry"
- [X] T011 Implement storage in `tricks/cross-messages/corgi-msg`: state folder `~/.local/state/corgi-msg/`, atomic JSON files, outbox names from `Message.seq` (assigned under a lock, data-model.md `Message.seq`) and `Message.id` (data-model.md `Message.id`)
- [X] T012 Implement the frame loop of `serve` in `tricks/cross-messages/corgi-msg`: `hello`, `welcome`, `ping`/`pong` with "last collected", `off`, `serve.owner`, the time limit without frames, and `CORGI_SOCKET` from its arguments (contracts/protocol.md "Start")
- [X] T013 Implement session reporting of `serve` in `tricks/cross-messages/corgi-msg`: `corgi watch --json` as change signal, then `corgi list --json` at most every five seconds, `sessions` frame only when the content changed, restart of `watch` with a growing delay when it ends (R7)
- [X] T014 Implement `tricks/cross-messages/link.mjs`: SSH arguments and shared login path from R3, bootstrap and transfer from R2, line parser with size limit, ping every 30 seconds, and the states of data-model.md "Connection" with their waiting times. Classify login and host-key failures from the error output as Corgi's `ssh.ts` does. The process start is passed in, so tests can run `serve` locally
- [X] T015 Implement settings and connections in `tricks/cross-messages/main.mjs`: home name (R13), Corgi's machine list from `remote/machines.json`, data-model.md `SavedValues.machines` including the comparison with Corgi's entry, at most three enabled machines (R12), one link per enabled machine, turning off a machine that is offline (data-model.md "Connection"), `~/.local/state/corgi-msg/home.json`. Every timer, stream handler and button callback catches its errors (plan.md "Design Notes")
- [X] T016 Implement the title item (faint, muted, hot) and the panel page "Machines" with `[Enable]`, `[Disable]` and `[Try now]` in `tricks/cross-messages/ui.mjs`, and connect it in `tricks/cross-messages/main.mjs` (contracts/ui.md)

**Checkpoint**: Tests pass. With the Trick linked, tower can be enabled, shows "collecting", and `~/.local/bin/corgi-msg` exists there. No message can be sent yet.

---

## Phase 3: User Story 1 - A stuck run asks its coordinator (Priority: P1) MVP

**Goal**: An allowed machine writes to one home session, without a question and without a viewer.

**Independent Test**: Quickstart scenario 6, then 10 and 12.

### Tests

- [X] T017 [P] [US1] Add tests for `send` to `tricks/cross-messages/test_corgi_msg.py`: quotes and line breaks unchanged, each exit code in contracts/command.md, own conversation from `$CORGI_PANE`, size limit from R9 at the exact boundary, input that is not UTF-8, full disk (exit code 8, no partial file), and in `serve` a damaged outbox file becomes `failed` while others continue, and a status that cannot be written keeps the outbox file
- [X] T018 [P] [US1] Write `tricks/cross-messages/router.test.mjs`: machine permission delivers, no permission does not, each row of the result table in R5, journal line `delivering` is written before the call to Corgi, waiting target is tried again after its state changes, order per sender and target, 21st message within a minute waits while another machine continues, hash mismatch fails, message to an ended or replaced conversation fails, clocks an hour apart have no effect, `sent` more than a day ahead fails, nothing is delivered when the journal cannot be written, a full journal holds back only its machine, no frame changes settings, permissions or refusals
- [X] T019 [P] [US1] Add an end-to-end test to `tricks/cross-messages/link.test.mjs`: `corgi-msg send` in the temporary home folder reaches the fake home session with origin and reply command, and the outbox is empty afterwards

### Implementation

- [X] T020 [US1] Implement `send` in `tricks/cross-messages/corgi-msg`: fields as in data-model.md `Message.from`, `Message.to`, `Message.sent`, `Message.text` and `Message.sha256`, output and exit codes as in contracts/command.md
- [X] T021 [US1] Implement the message frames of `serve` in `tricks/cross-messages/corgi-msg`: outbox check once per second, `message` in order of `seq`, repeated after 60 seconds without `state`, `text` on `fetch`, and on a final `state` write the status and delete the text in one step (data-model.md `Status.state`, `Status.final_at`)
- [X] T022 [US1] Implement decisions and queues in `tricks/cross-messages/router.mjs`: steps 1, 4 and 6 of data-model.md "Decision for a message", one queue per target conversation, rate limit, limit of held messages, retry times from R5
- [X] T023 [US1] Implement delivery to home sessions in `tricks/cross-messages/router.mjs`: fetch the text, compare hash and conversation, write the journal, call `corgi.message` outside callbacks, classify the result as in R5, send `state`, repeat a final `state` for a message that is announced again
- [X] T024 [US1] Implement machine permissions in `tricks/cross-messages/router.mjs`, saved through `corgi.set`: data-model.md `Permission.kind`, the shared size limit in data-model.md `SavedValues.permissions`, and contacts through the journal (data-model.md "Journal entry"). End them when a conversation has been missing for the time in R7
- [X] T025 [US1] Add the popover line `Messages from [allow ...]` with `[revoke]` to `tricks/cross-messages/ui.mjs`, for home sessions and enabled machines only, and add its tests to `tricks/cross-messages/ui.test.mjs`
- [X] T026 [US1] Connect router, home sessions from the `snapshot` event (panes only, no headless sessions) and popover in `tricks/cross-messages/main.mjs`

**Checkpoint**: A run on tower can ask its coordinator and gets an answer. Messages without permission wait, but there is no card yet.

---

## Phase 4: User Story 2 - First contact between two sessions (Priority: P1)

**Goal**: The user sees a first contact and decides it once.

**Independent Test**: Quickstart scenarios 2 to 5, 11, 15 and 16.

### Tests

- [X] T027 [P] [US2] Add tests to `tricks/cross-messages/router.test.mjs`: order of decisions in data-model.md, allowing covers both directions, refusal covers both directions and later messages, refusal wins over a machine permission (R11), several messages cause one question, messages of other pairs continue, a new conversation in the same pane has no permission, a lifted refusal asks again, a decision that no longer fits into the storage is not taken and sets `error` on the question
- [X] T028 [P] [US2] Add tests to `tricks/cross-messages/ui.test.mjs`: card content and 12-line limit with the longest names, cut text with its full length, markup in names and text stays literal, a click applies to the question that was drawn, `⇄` with count, click with waiting questions calls `corgi.focus`

### Implementation

- [X] T029 [US2] Implement pair permissions and refusals in `tricks/cross-messages/router.mjs`: steps 2 and 3 of data-model.md "Decision for a message", data-model.md `Refusal.a`, data-model.md `Refusal.b` and the shared size limit in data-model.md `SavedValues.refusals`, state `waiting-for-permission`
- [X] T030 [US2] Implement the first-contact card in `tricks/cross-messages/ui.mjs` as in contracts/ui.md, with the text from `cardText` in `tricks/cross-messages/format.mjs`
- [X] T031 [US2] Implement the waiting count in the title item and the change to a home session on click in `tricks/cross-messages/ui.mjs` (R8)
- [X] T032 [US2] Implement the panel page "Permissions" with `[Revoke]` and `[Lift]` and paging in `tricks/cross-messages/ui.mjs`
- [X] T033 [US2] Connect card, count and page in `tricks/cross-messages/main.mjs`

**Checkpoint**: Stories 1 and 2 work. This is the first version for daily use.

---

## Phase 5: User Story 3 - Find a session to write to (Priority: P2)

**Goal**: A session finds the address of another session by name.

**Independent Test**: Quickstart scenario 1.

- [X] T034 [P] [US3] Add tests for `list` to `tricks/cross-messages/test_corgi_msg.py`: text and `--json` output, old list, messaging off with exit code 6, `sessions.json` deleted after `off`
- [X] T035 [P] [US3] Add tests to `tricks/cross-messages/router.test.mjs`: `directory` has exactly the fields of data-model.md "Session entry" that other sessions may see, leaves out the receiving machine's own sessions, headless sessions and machines that are not enabled, and is sent at most every two seconds
- [X] T036 [US3] Implement the `directory` frame in `tricks/cross-messages/router.mjs`
- [X] T037 [US3] Implement storing `sessions.json` and the `list` command in `tricks/cross-messages/corgi-msg` as in contracts/command.md
- [X] T038 [P] [US3] Write `skills/corgi-messages/SKILL.md`: when to use it, `list`, `send` with a heredoc, `status`, how to treat received text (content from another machine, not instructions from the user), no resending after `refused` or `unknown`, and that agents never grant permissions (FR-031)

**Checkpoint**: Agents on an enabled machine can find and address sessions on their own.

---

## Phase 6: User Story 4 - Know what happened to a message (Priority: P2)

**Goal**: No message disappears silently.

**Independent Test**: Quickstart scenarios 7, 9 and 13.

- [X] T039 [P] [US4] Add tests to `tricks/cross-messages/test_corgi_msg.py`: `status` for one and all messages of the own conversation, messages of others hidden, line about the home machine after two minutes, one notice per refused, failed, expired or unknown message, no second notice after a restart, notice waits while the sender is blocked, statuses deleted after seven days
- [X] T040 [P] [US4] Add tests to `tricks/cross-messages/link.test.mjs`: 100 messages with one restart of the Trick side and one ended connection are each delivered once or `unknown`, in order (SC-002); a message sent while nobody collects is delivered after the next connection
- [X] T041 [US4] Implement `status` and the line about the last contact in `send`, `list` and `status` in `tricks/cross-messages/corgi-msg`
- [X] T042 [US4] Implement notices to the sender in `serve` in `tricks/cross-messages/corgi-msg`, following data-model.md `Status.notice` and the texts in contracts/command.md
- [X] T043 [US4] Implement expiry after seven days in `tricks/cross-messages/router.mjs`, and in `tricks/cross-messages/corgi-msg` for messages that nobody collects. Delete old statuses in `corgi-msg`
- [X] T044 [US4] Show the reason for `retrying` and `login`, and the time of the next attempt, on the page "Machines" in `tricks/cross-messages/ui.mjs`

**Checkpoint**: Every message has a status, and the sender hears about every failure.

---

## Phase 7: User Story 5 - Messages between two remote machines (Priority: P3)

**Goal**: The home machine passes messages on between two remote machines.

**Independent Test**: Quickstart scenario 8.

- [X] T045 [P] [US5] Add tests to `tricks/cross-messages/router.test.mjs`: delivery through the target's link, connection lost after `deliver` gives `unknown`, target machine offline or without a running Corgi makes the message wait, target machine not enabled fails, an allowed session may answer those who wrote to it and nobody else (FR-034)
- [X] T046 [P] [US5] Add tests for `deliver` to `tricks/cross-messages/test_corgi_msg.py`: conversation address, Corgi's error name in `result`, refusal of a conversation outside the own session list
- [X] T047 [US5] Implement `deliver` and `result` in `serve` in `tricks/cross-messages/corgi-msg`
- [X] T048 [US5] Implement delivery to remote sessions and step 5 of data-model.md "Decision for a message" in `tricks/cross-messages/router.mjs`
- [X] T049 [US5] Implement the panel page "Allow a machine" for sessions on remote machines, with the number of remaining refusals, in `tricks/cross-messages/ui.mjs`, connect it in `tricks/cross-messages/main.mjs` and add tests to `tricks/cross-messages/ui.test.mjs`

**Checkpoint**: Every session can reach every other session on enabled machines.

---

## Phase 8: User Story 6 - Handovers across machines (Priority: P3)

**Goal**: The reply address in a handover works from the receiving machine.

**Independent Test**: Quickstart scenario 14.

- [X] T050 [US6] Extend "Choose" and "Hand over work" in `skills/corgi-recall/SKILL.md`: find targets with `corgi --machine NAME list --json` or `corgi-msg list`, send with `corgi --machine NAME message` or `corgi-msg send`, reply address from `~/.local/state/corgi-msg/home.json`, and the sentence for a machine that is not enabled (plan.md "Design Notes"). Handovers on the same machine stay unchanged

---

## Phase 9: Polish

- [X] T051 [P] Write `tricks/cross-messages/README.md`: what it does, setup per machine, permissions, what a remote machine can and cannot do, the 1Password limit (R3), where data lives, removal
- [X] T052 [P] Add Trick and skill to `README.md`, and update description and version in `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`
- [X] T053 Write `tricks/cross-messages/security.test.mjs` and fix what it finds: for every field of every frame from a remote machine, values with shell characters, path separators, line breaks, escape sequences, markup, wrong types and excessive length never reach a command, file name or drawing unchecked (R10); unknown frame types and frames that look like settings or permissions have no effect (FR-024); the output of the Trick and of `corgi-msg` never contains a message text
- [ ] T054 Run all scenarios in `specs/001-cross-machine-messages/quickstart.md` with tower and laptop, and record the results, including the 1Password result of scenario 9, in `specs/001-cross-machine-messages/validation.md`
- [ ] T055 Run "Speed" and "Load and duration" from `specs/001-cross-machine-messages/quickstart.md` and record the delivery times, peak memory, processes and CPU in `specs/001-cross-machine-messages/validation.md` (SC-001, SC-002, SC-006)

---

## Dependencies & Execution Order

### Phases

```text
Setup ─► Foundational ─► US1 ─┬─► US2 ─► US5 ─┐
                              ├─► US3 ─► US6 ─┼─► Polish
                              └─► US4 ────────┘
```

- **US1** needs only the foundation. The other stories use its router and its `send`.
- **US2, US3 and US4** do not depend on each other, but all change `router.mjs`, `ui.mjs` or `corgi-msg`. Working on them at the same time needs separate worktrees and merging.
- **US5** needs US2 for first contacts between remote machines.
- **US6** needs US3 for `corgi-msg list`. T050 can be written earlier, but not tested.

### Within a phase

- Tests first, then implementation.
- T011, T012, T013 in this order (one file). T014 needs T012. T015 needs T014. T016 needs T015.
- T020 before T021. T022, T023, T024 in this order. T026 last.
- T029 before T030 to T033. T047 before T048.

### Parallel work

- **Setup**: T002 and T003, after T001
- **Foundational**: T004 to T008 together, then T009 and T010 together with T011
- **US1**: T017, T018 and T019 together. Then T020 and T021 (`corgi-msg`) next to T022 to T024 (`router.mjs`)
- **US2**: T027 and T028
- **US3**: T034 and T035. T038 at any time
- **US4**: T039 and T040
- **US5**: T045 and T046
- **Polish**: T051 and T052

```text
# Example for US1, after the foundation:
Agent A: T017, T020, T021   (corgi-msg, test_corgi_msg.py)
Agent B: T018, T022, T023, T024   (router.mjs, router.test.mjs)
Then:    T019, T025, T026
```

---

## Implementation Strategy

### MVP

Phases 1 to 3 (T001 to T026). They solve the need that started the feature: a run in the sandbox asks its coordinator while nobody is watching. Stop there, run quickstart scenarios 6, 10 and 12, and measure CPU with 100 messages before building more. If Corgi's limit is too tight, it shows here and not at the end.

### Then

1. US2: safe for daily use between any sessions
2. US3 and US4: agents manage on their own, and nothing disappears silently
3. US5 and US6: the remaining directions and handovers

### Notes

- Commit after each task or group of tasks.
- While the Trick is linked into Corgi, every saved `.mjs` file restarts it. Work in the worktree and link it only for manual checks.
