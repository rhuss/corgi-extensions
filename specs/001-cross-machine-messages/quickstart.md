# Quickstart: Checking That It Works

Commands and output are described in [contracts/command.md](contracts/command.md), the drawings in [contracts/ui.md](contracts/ui.md).

## Requirements

- The home machine runs a Corgi build with Tricks and title items (`corgi tricks list` works).
- `corgi machine status tower` and `corgi machine status laptop` succeed.
- Python 3.9 or later on each remote machine.

## Automated tests

```sh
(cd tricks/cross-messages && node --test)
python3 -m unittest discover -s tricks/cross-messages -p 'test_*.py'
```

`link.test.mjs` runs the real `corgi-msg serve` as a local process with a temporary home folder and a fake `corgi`. It covers the whole path without SSH.

## Setup

```sh
ln -s "$PWD/tricks/cross-messages" "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks/cross-messages"
corgi tricks reload
```

Click `⇄` in the sidebar, then `[Enable]` for tower. The state changes to "connected". On tower, install the plugin `corgi-extensions` for the agent skill.

## Scenarios

| # | Do | Expect | Covers |
|---|---|---|---|
| 1 | In a tower session: `~/.local/bin/corgi-msg list` | home sessions with address, state and name, nothing else | US3, FR-005 |
| 2 | Send from tower to a home session | card appears, nothing is delivered, status `waiting-for-permission` | US2, FR-018 |
| 3 | Send while a tower workspace is shown | the card opens there by itself without taking the keys. After Esc, `⇄` stays yellow and hovering shows the card again | FR-033 |
| 4 | Allow, then send again | both messages arrive with origin, no second question | US2, FR-019, SC-005 |
| 5 | From another session: refuse, send again | sender gets one notice per message, no second question | FR-027, FR-032 |
| 6 | Allow tower on a coordinator's popover card, detach all viewers, send, run the reply command from the message | message arrives, answer reaches the sender | US1, FR-006, FR-020, SC-003 |
| 7 | Disable the Trick, send, wait three minutes, check the status, enable it | "has not collected messages for 3 minutes", then delivered once | US4, FR-009, FR-028 |
| 8 | Enable laptop too, send from tower to laptop, answer | origin `tower`, answer arrives after permission | US5, FR-034 |
| 9 | Lock 1Password, end the shared login (`ssh -S <path> -O exit laptop`), press `[Try now]` | no password prompt from `ssh`, state "login" with reason. Note whether 1Password shows a dialog | FR-029, FR-030, R3 |
| 10 | Send a text that contains a fake origin and a fake reply line | both appear with `> ` below the real origin | FR-014, SC-004 |
| 11 | Edit an outbox file on tower after the card has appeared, then allow | `failed`, text not delivered | SC-004 |
| 12 | Open a menu in the target session, or leave a draft, then send | message waits, arrives when the session is free | FR-008 |
| 13 | After delivery: `rg -l "<part of the text>" ~/.local/state/corgi-msg` on both machines | no hits | FR-035 |
| 14 | Hand over a task with `corgi-recall` from a home session to tower, run the reply command there | answer reaches the home session | US6, FR-016 |
| 15 | Run `/clear` in an allowed session, send to it again | first contact, no delivery | FR-021 |
| 16 | Revoke a permission in the panel, send again | first contact, no delivery | FR-022 |
| 17 | Disconnect tower, disable it, connect it again, then `corgi-msg status` there | "turning off" until then, afterwards messaging is reported as off | edge case "machine disabled" |

## Speed

With permission and an open connection, send 40 messages from tower, one every four seconds (below the rate limit). `corgi-msg status --json` has `sent` and `final_at`, both by the clock of tower. At least 38 of 40 differences are at most 10 seconds (SC-001).

## Load and duration

1. With permission, send 100 numbered messages from tower in a loop. Run `corgi tricks reload` once and end the SSH process of the Trick once in between.
2. After about six minutes, every number has arrived once, in order, or has the status `unknown` (FR-007, FR-011, FR-025, SC-002).
3. `corgi tricks list` still shows `cross-messages  running` (SC-006).
4. Leave two machines enabled for 24 hours and check again.
