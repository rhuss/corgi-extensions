# Validation

**Date**: 2026-12-25

## Done without real machines

| Check | Result |
|---|---|
| JavaScript tests (`node --test`) | 162 of 162 passed |
| Python tests (`python3 -m unittest`) | 54 of 54 passed |
| Character widths, all of Unicode against Corgi's own measurement | none counted too narrow |
| 100 messages with one restart and one killed connection (SC-002, time sped up 60 times) | each delivered once or `unknown`, in order |
| Run in Corgi's own Trick runtime (installed build 69de4345), with a local process instead of SSH | panel, card, permission, delivery and popover work |
| Memory of the Trick process there | 25 MB footprint, 65 MiB resident |
| CPU while idle, one connection | 0.1% of a core for the Trick, 0.3% with the simulated remote side |
| CPU for 100 messages of 5 KB at once | 0.02 s, 20 delivered within 0.6 s, the rest held back by the rate limit |

## Done with tower and laptop

| Check | Result |
|---|---|
| Enabling tower in the panel | connected, `corgi-msg` installed |
| Scenario 2, first contact | card on mini, nothing delivered before the decision |
| Scenario 4, second message from the same session | delivered without a question, 1 second after sending |
| Reply with the command from the message | reached the session on tower |
| Scenario 6, no viewer attached | with a permission for the machine, delivered 0.3 seconds after sending, without a question. The coordinator sent its answer 5 seconds later, still without a viewer |
| Scenario 8, tower to laptop and back | delivered through mini in both directions, about 1 second each after the permission |
| Scenario 13, texts after delivery | none left on either machine |
| Found on the way | `corgi-msg` started a shim of mise, which set up a Python for the project folder. It now uses `/usr/bin/python3` |
| Found on the way | A Claude session that bypasses permission prompts holds messages for its user and drops them after five minutes. The README names the setting for unattended runs |
| Found on the way | A pane that is older than the last update of Corgi can lose its hooks, see tals/corgi#324. `corgi-msg list` shows such sessions as unreachable |

## Open: needs tower, laptop and the user

The user has to enable machines and grant permissions (FR-031), so an agent cannot run these alone.

- [ ] The other quickstart scenarios
- [ ] Scenario 9: does 1Password show a dialog?
- [ ] Speed (SC-001) over SSH
- [ ] Load with two real connections, processes and memory including `ssh` (SC-006)
- [ ] 24 hours with two machines (SC-006)
