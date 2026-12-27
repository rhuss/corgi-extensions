# cross-messages

Lets agent sessions on other machines send messages to sessions here, and to each other. An unattended run in a sandbox can ask its coordinator a question while no viewer is attached, and gets the answer as a prompt.

The Trick runs on your computer (the home machine). It opens one SSH connection to each machine you enable, collects the messages that sessions there leave with the command `corgi-msg`, and delivers them after you allowed it. Other machines never connect to yours.

## Setup

You need a Corgi with Tricks and cards for title items (tals/corgi#74 and #198), a remote machine that `corgi machine list` shows, and Python 3.9 or later on that machine. No packages and no version manager are needed: `/usr/bin/python3` is used if it is new enough, otherwise `python3` from the PATH.

```sh
ln -s "$PWD/corgi-extensions/tricks/cross-messages" "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks/cross-messages"
corgi tricks reload
```

Then for each machine:

1. Click `⇄` in the sidebar title row and enable the machine. The Trick installs `~/.local/bin/corgi-msg` there and keeps it up to date.
2. Install the [corgi-messages](../../skills/corgi-messages) skill for the agents on that machine, as described in the [main README](../../README.md#skills).

### Claude sessions without permission prompts

A Claude session that bypasses permission prompts asks its user before it takes a message from another session ("Held message from another session"). Without an answer, Claude Code drops the message after five minutes, and the sender still sees `delivered`. An unattended run therefore needs this setting where it receives messages.

For a single run, which is the narrower choice:

```sh
claude --settings '{"crossSessionInbound": "accept"}'
```

For all sessions of that user, choose it in `/config` under **Messages from your other sessions**.

With `accept`, Claude takes messages from every session that can reach it, not only those from this Trick. For messages from other machines, your permission in Corgi still comes first. Use it where you trust all sessions of that user, for example in a sandbox.

## Permissions

Without a permission, nothing is delivered. There are two kinds, and only you can grant them, by clicking in Corgi:

- **First contact**: when a session writes to another one for the first time, a card shows who writes to whom and how the text starts. Allowing it covers both sessions in both directions. Refusing it lasts as well, and later messages are refused without asking.
- **A whole machine**: allow all sessions of a machine to write to one session, before anything happens. Use the popover card of a session here, or the page **Allow in advance** for a session elsewhere. You need this for runs while you are away, since a first contact otherwise waits for you. That session may answer those who wrote to it.

A permission belongs to the conversations. It survives restarts and ends when one of them ends, for example with `/clear`. The panel lists everything and can revoke it.

The card opens by itself below `⇄`, whichever machine you are looking at, and never takes the keys. If you close it with Esc or `×`, the question keeps waiting: `⇄` stays yellow, and hovering or clicking shows the card again. After a new question appears, the card ignores clicks for a second. **More** leads to the other pages, and **Question** back.

A click on `⇄` holds the card and gives it the keys: the cursor keys and Tab move, Enter presses, Esc closes. The panel behind it works the same way.

## What another machine can and cannot do

It can leave messages, read the state of its own messages, and see the machine, pane number, name and state of the sessions on this computer and on your other enabled machines. It can't read panes, type into them, run commands or change permissions. Every message starts with the machine it came from, and every line of its text is quoted.

All programs of your user on a remote machine count as one. They can pretend to be another session there, so allowing one session on a machine in effect trusts that machine. Agents on the home machine run as you, and nothing technical stops one that changes the files of this Trick.

## Limits

- 20 messages per minute from one machine, further ones wait
- 500 waiting messages and five open questions per machine, further ones come up later
- 60 KiB per message, including the quoting
- three enabled machines at the same time
- messages expire after seven days

When Corgi says that a message may or may not have arrived, it isn't sent again, and the sender is told so. Characters that nobody sees but a language model reads are removed from every text.

## When a machine is not connected

`⇄` is green while all enabled machines are connected, and gray when none is enabled. With a problem it turns red, and the panel shows the reason. After a failed login, the next attempt is five minutes later. When you change a machine in Corgi, for example its SSH target, enable it again in the panel. `corgi machine reconnect NAME` logs in, and **Try now** uses that login.

`ssh` is never allowed to ask you anything here. A password manager with its own SSH agent, such as 1Password, may still show its own dialog when it is locked.

When Corgi stopped the Trick, `⇄` is missing. **Settings → Tricks** shows why, and `corgi tricks reload` starts it again.

## Where things are

| Where | What |
|---|---|
| Corgi's saved values for this Trick | machines, permissions, refusals |
| `~/.local/state/corgi-msg/home/` on the home machine | which message had which outcome, for seven days, without texts |
| `~/.local/state/corgi-msg/` on a remote machine | waiting messages with their texts, and outcomes for seven days |

A text is deleted as soon as the outcome of its message is final.

To remove everything, disable the machines in the panel, delete the link in Corgi's tricks folder, and delete `~/.local/bin/corgi-msg` and `~/.local/state/corgi-msg` on each machine.

## Tests

```sh
cd tricks/cross-messages
node --test
python3 -m unittest
```

They need no Corgi and no SSH, only Node 22 and Python 3.9 or later.
