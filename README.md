# corgi-extensions

Extensions for [Corgi](https://github.com/tals/corgi).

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
