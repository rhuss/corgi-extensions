# corgi-extensions

Extensions for [Corgi](https://github.com/tals/corgi): tricks that customize its UI, skills for the agents it runs, and adapters that feed other tools' exports into it.

## Adapters

Each folder under `adapters/` is one adapter: a command another tool runs with its export document on stdin.

| Adapter | What it does |
| --- | --- |
| [aprofile](adapters/aprofile) | Pushes aprofile's export targets into Corgi's account inventory, with refuse-on-drift and per-flavor launcher rows |

## Tricks

[Tricks](https://github.com/tals/corgi/pull/74) are small scripts that customize Corgi's UI. Each folder under `tricks/` is one trick.

| Trick | What it does |
| --- | --- |
| [account-colors](tricks/account-colors) | Colors the sidebar marker of each agent by its account, using the profile's color for aprofile accounts |
| [cross-messages](tricks/cross-messages) | Lets agent sessions on other machines send messages to sessions here, after you allow it |

### Install

Link a trick into Corgi's tricks folder, then reload:

```sh
git clone https://github.com/rhuss/corgi-extensions.git
ln -s "$PWD/corgi-extensions/tricks/account-colors" "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks/account-colors"
corgi tricks reload
```

Corgi watches the linked folder, so a `git pull` takes effect without a reload. An account whose folder is an [aprofile](https://github.com/rhuss/aprofile) profile takes that profile's color (`aprofile edit <profile> --color`, effective after `aprofile sync`); other accounts get colors from a palette, which **Settings → Tricks** (`prefix i`) or `corgi tricks palette` can change. Tests: `cd tricks/account-colors && node --test`.

## Skills

Each folder under `skills/` is one agent skill. They call the `corgi` CLI, so they only work in agents that run inside Corgi.

| Skill | What it does |
| --- | --- |
| [corgi-recall](skills/corgi-recall) | Recalls what earlier or other sessions concluded, with sources, and hands a task to the live session that owns an area after you confirm |
| [corgi-messages](skills/corgi-messages) | Sends messages from a remote machine to sessions on other machines, together with the cross-messages trick |

### Install in Claude Code

The repository is a plugin marketplace:

```
/plugin install corgi-extensions --marketplace rhuss/corgi-extensions
```

On Claude Code before 2.1.275, add the marketplace first with `/plugin marketplace add rhuss/corgi-extensions`, then run `/plugin install corgi-extensions@corgi-extensions`. Get new versions with `/plugin marketplace update corgi-extensions`.

### Install in Codex and Pi

Link a skill into the agent's skills folder:

```sh
git clone https://github.com/rhuss/corgi-extensions.git
ln -s "$PWD/corgi-extensions/skills/corgi-recall" ~/.codex/skills/corgi-recall
ln -s "$PWD/corgi-extensions/skills/corgi-recall" ~/.pi/agent/skills/corgi-recall
```

Corgi shares these folders across an agent's accounts, so one link covers all of them. A `git pull` updates the skill.
