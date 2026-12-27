# Contract: Protocol Between Trick and `corgi-msg serve`

JSON lines over standard input and output of one SSH command. The field `t` names the frame type. Version 1. A line has at most 128 KiB. Unknown frame types are ignored, malformed lines close the connection.

## Start

1. The Trick runs `ssh ... TARGET sh -c "exec python3 -c <bootstrap> <corgi executable> <corgi socket>"`.
2. It writes one line `{"size", "sha256"}` and then the bytes of `corgi-msg`.
3. The bootstrap checks the hash, replaces `~/.local/bin/corgi-msg` if needed and becomes `corgi-msg serve`.
4. The Trick ignores all output before the `hello` frame (login banners).

`serve` ends when its input closes, after 90 seconds without a frame, or when a newer `serve` has taken over (`serve.owner`).

## Remote to home

| Frame | Fields | Meaning |
|---|---|---|
| `hello` | `version` | first frame |
| `error` | `reason`, `kind` | before the connection ends: `corgi-msg` could not be installed or cannot write its files, or, with `kind: "replaced"`, another Corgi collects from this machine. After that one the home machine waits five minutes |
| `sessions` | `corgi` (reachable or not), `sessions`: list of `pane`, `conversation`, `name`, `state` | complete list, at start and on change. If Corgi is not running there, messages are still collected, messages to that machine wait, and the panel says so |
| `message` | all fields of a message without `text`, plus `preview` (exactly the first 400 characters, or all) | the oldest 500, announced at start and when new, in order of `seq` |
| `text` | `id`, `text` | answer to `fetch` |
| `result` | `id`, `ok`, `error` | outcome of `deliver`. `error` is Corgi's error name, or `NoCorgi` when Corgi is not running there, so that nothing was sent |
| `pong` | | answer to `ping` |

## Home to remote

| Frame | Fields | Meaning |
|---|---|---|
| `welcome` | `version`, `name` (of this machine), `home` (name) | answer to `hello`, messaging is on |
| `directory` | `sessions`: list of `machine`, `pane`, `name`, `state` | sessions elsewhere, on change, at most every two seconds |
| `state` | `id`, `state`, `reason` | new status; a final one deletes the text |
| `fetch` | `id` | request the text |
| `deliver` | `id`, `conversation`, `text` (complete, with origin) | deliver to a local session, once |
| `ping` | | every 30 seconds, updates "last collected" |
| `off` | | messaging was turned off: delete `sessions.json`, mark as off, exit with code 10, which confirms it. No other end has this code. Can come instead of `welcome` |

## Rules

- The home machine writes `delivering` to its journal and flushes it to disk before it calls Corgi or sends `deliver`.
- A `text` whose hash, length or first 400 characters differ from the announcement makes the message `failed`: the user decided on what the card showed.
- An announcement with invalid fields is answered with `failed` and not kept.
- If a message with a final state is announced again, the home machine repeats the `state` frame. This replaces an acknowledgement.
- A `deliver` without `result` when the connection ends is `unknown`.
- `serve` accepts `deliver` only for a conversation in its own current session list.
- A message whose `sent` is more than one day in the future is `failed` ("clock"). Smaller differences between the clocks have no effect.
- `serve` turns a damaged outbox file into status `failed` ("damaged"), with the identifier from the file name, and deletes it.
- When `serve` cannot write a status, it keeps the outbox file. The home machine repeats the `state` frame at the next announcement.
- No frame from a remote machine can change settings, permissions or refusals. There is no such frame type.

## Order and limits

- One queue per source machine and target conversation, and one delivery at a time per target. A machine that is away or silent holds back only its own messages. Messages waiting for permission are skipped.
- Nothing is tried while the target waits on a prompt. After `AgentBusy` the waiting time grows from 15 seconds (30 on a remote machine) to five minutes, and starts early when the state of the target changes.
- At most 20 deliveries per source machine within 60 seconds.
- At most 100 sessions per machine and 100 KiB in a `directory`. New or renamed sessions are sent within two seconds, mere changes of state every 15 seconds.
- A connection that sends more than 2,000 frames or 8 MiB at once, or lastingly more than 20 frames or 256 KiB per second, is closed. So is one with 64 KiB of output before `hello`, or 64 KiB on standard error within an hour. The waiting time starts from the beginning only after a connection has lasted a minute.
- `serve` drops a frame it cannot handle and logs the kind of error. Any other unexpected error ends it with exit code 1.
- At most 500 waiting messages per source machine are held. The rest are taken up on later announcements, which `serve` repeats every 60 seconds together and in order, for messages without a stored `state` frame. While the journal cannot be read, everything is left there. A message that was left there holds back later ones of its machine, so that none overtakes it.
