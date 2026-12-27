# Data Model

**Spec**: [spec.md](spec.md) | **Decisions**: [research.md](research.md)

## Common values

| Value | Rule |
|---|---|
| Machine name | `[A-Za-z0-9][A-Za-z0-9._-]{0,47}`, not `local` (Corgi's rule) |
| Address | `<machine>:<pane>`, for example `mini:1039` |
| Conversation | `<provider>:<session>`; provider `[a-z0-9_-]{1,32}`, session `[A-Za-z0-9._-]{1,128}` |
| Message identifier | `m-` and 12 random characters from `a-z2-7` |
| Times | Unix milliseconds |

## Message

Stored as `outbox/<seq>-<id>.json` on the sending machine until the outcome is final.

| Field | Meaning |
|---|---|
| `id` | identifier |
| `seq` | increasing number per machine, assigned under a lock, gives the order |
| `sent` | time sent, by the clock of the sending machine |
| `from` | pane, conversation and session name, as reported by the sending machine |
| `to` | machine and pane |
| `text` | the text, control characters removed |
| `sha256`, `chars` | hash and length of the text |

The sending machine's name is not a field. The home machine takes it from the connection (FR-013).

### States

```text
waiting ──────────────► delivering ──► delivered
   │  ▲                     │
   │  └── target blocked ◄──┤
   ▼                        ├──► failed
waiting-for-permission      └──► unknown
   ├──► (allowed) waiting
   └──► refused

waiting, waiting-for-permission ──► expired  (seven days after `sent`)
waiting, waiting-for-permission ──► failed   (target ended, unknown machine)
```

- `delivering` exists only in the journal. Senders see it as `waiting`.
- Final: `delivered`, `refused`, `failed`, `expired`, `unknown`. A final state never changes.
- `delivering` found at start becomes `unknown`.

## Status

`status/<id>.json` on the sending machine, written for every state the home machine reports. With a final one, the outbox file is deleted in the same step. Kept for seven days after that.

| Field | Meaning |
|---|---|
| `id`, `from`, `to`, `sent` | as in the message |
| `state`, `reason` | outcome, and a short reason for `failed` and `refused` |
| `final_at` | time |
| `notice` | `none` (delivered), `pending`, `sending`, `sent` or `dropped` (sender ended). `sending` found at start becomes `sent`, so a notice is never repeated. `pending` again only after an error with which Corgi sent nothing |

## Journal entry (`JournalEntry`, home machine)

One JSON line per change; the last line for a message counts. No texts, no previews.

| Field | Meaning |
|---|---|
| `machine`, `id` | key |
| `from`, `to` | conversations and panes |
| `sent`, `at` | times |
| `state` | as above |

Rewritten without old entries at start and once a day. Entries go seven days after the later of `sent` and the final `at`. Delivery times of the last minute rebuild the rate limit after a restart.

A second kind of line, a **contact**, has `kind: "contact"`, `machine`, `from`, `to` and `at`, and no message identifier. It is kept as long as the machine permission it belongs to, at most 1,000 per permission (the oldest go first).

At most 10,000 message entries per machine. Above that, its messages wait and the panel says why. When the journal cannot be read or written, nothing is delivered, the panel says so, and it is tried again every minute. Only checked values are stored, never a text from another machine. A contact is recorded for `delivered` and `unknown`.

## Saved values (`SavedValues`, home machine, `corgi.set`)

| Key | Content |
|---|---|
| `home_name` | the home machine's name |
| `machines` | per name: `enabled`, `off_pending`, and `target`, `home`, `socket` as they were when enabled. When Corgi's entry differs, the machine counts as not enabled |
| `permissions` | list |
| `refusals` | list |

`permissions` and `refusals` have at most 24 KiB each in JSON form (about 75 entries), so that refusals can never prevent a permission. Refusals of one machine have at most 8 KiB. When a decision no longer fits, it is not taken: the card stays and says that entries must be revoked or lifted first. Nothing is removed silently.

### Permission

Either

- `kind: "pair"`, `a` and `b`: each a machine and conversation, valid in both directions, or
- `kind: "machine"`, `machine` and `target` (machine and conversation). Which conversations on `machine` have already written to `target` and may be answered (FR-034) is recorded as contacts in the journal, not here, because a remote machine could fill this limited storage.

Both have `id`, `granted` (time) and a display name for each side.

### Refusal

`id`, `a` and `b` as in a pair, `refused` (time), display names.

### Decision for a message

Checked in this order, first match counts:

1. Machine not enabled: the message stays, status says messaging is off.
2. Refusal for the two conversations: `refused`.
3. Pair permission: deliver.
4. Machine permission for sender's machine and target: deliver, record a contact in the journal.
5. Machine permission for target's machine and sender, and a contact from target to sender: deliver.
6. Otherwise `waiting-for-permission`.

A permission or refusal ends when one of its conversations is missing for ten minutes (research R7), or by the user.

## Session entry

| Field | Meaning |
|---|---|
| `machine`, `pane`, `name`, `state` | what other sessions see (FR-005). `state` is `unreachable` when the conversation is not known |
| `conversation` | known to the home machine only, never sent to another machine |

A remote machine stores the list it receives as `sessions.json`, with the time.

## Connection (home machine, memory only)

`off`, `connecting`, `collecting`, `retrying` (network, next attempt after 5 to 60 seconds), `login` (login or host key, next attempt after five minutes), `turning-off`, each with a reason.

**Changed**: when Corgi's entry for an enabled machine is different or gone, it is not used, and the panel says why.

**Turning off**: `off_pending` is set until the machine has confirmed `off` by ending with exit code 10. If it is not connected, the Trick keeps trying with the usual waiting times for up to seven days, only to deliver `off`. Until then the machine counts towards the limit of three, and nothing is collected from it.

"Try now" leads to `connecting` from any of them.

## Files

| File | Written by | Read by |
|---|---|---|
| `~/.local/state/corgi-msg/home/<runtime>/journal.jsonl` (home) | Trick | Trick |
| `~/.local/state/corgi-msg/home.json` (home): `name`, `machines` (enabled ones) | Trick | skill `corgi-recall`, for the reply address |
| `config.json` (remote): `enabled`, `name`, `home`, `executable`, `socket` | `serve` | all commands |
| `contact.json` (remote): `at`, time of the last contact | `serve`, on `welcome` and `ping` | `send`, `list`, `status` |
| `sessions.json` (remote): `updated`, `sessions` | `serve` | `list` |
| `serve.owner` (remote): the running `serve` | `serve` | `serve` |
| `outbox/`, `status/` (remote) | all commands and `serve` | all commands and `serve` |

Remote files are in `~/.local/state/corgi-msg/`.
