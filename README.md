# corgi-extensions

Extensions for [Corgi](https://github.com/tals/corgi): tricks that customize its UI, and skills for the agents it runs.

## Tricks

[Tricks](https://github.com/tals/corgi/pull/74) are small scripts that customize Corgi's UI. Each folder under `tricks/` is one trick.

| Trick | What it does |
| --- | --- |
| [account-colors](tricks/account-colors) | Colors the sidebar marker of each agent by its account |

### Install

Link a trick into Corgi's tricks folder, then reload:

```sh
git clone https://github.com/rhuss/corgi-extensions.git
ln -s "$PWD/corgi-extensions/tricks/account-colors" "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks/account-colors"
corgi tricks reload
```

Corgi watches the linked folder, so a `git pull` takes effect without a reload. Colors are assigned per account and can be changed in **Settings → Tricks** (`prefix i`) or with `corgi tricks palette`.

## Skills

Each folder under `skills/` is one agent skill. They call the `corgi` CLI, so they only work in agents that run inside Corgi.

| Skill | What it does |
| --- | --- |
| [corgi-recall](skills/corgi-recall) | Recalls what earlier or other sessions concluded, with sources, and hands a task to the live session that owns an area after you confirm |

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
