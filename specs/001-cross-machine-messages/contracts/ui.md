# Contract: What the User Sees in Corgi

All of it is drawn by the Trick on the home machine. Permissions are granted only here (FR-031).

## Symbol

`⇄` in the sidebar title row, visible whichever machine the viewer shows. Always one cell, since Corgi leaves out a wider one when the row is short.

| Color | Meaning |
|---|---|
| faint | no machine enabled |
| accent (green in Corgi's default theme) | all enabled machines are being collected |
| hot | at least one enabled machine is not, or its entry in Corgi changed |
| warm | a first contact waits, takes priority |

The symbol has one card. Corgi draws its frame, title line, `×` and dividers, opens it on hover and click, and handles its keys (`docs/tricks.md` there, "Cards for title items"). The Trick is not told whether it is open. All pages are 64 cells wide.

## First contact

```text
╭──────────────────────────────────────────────────────────────────╮
│ First contact                                          1 of 3  × │
│ From tower pane 12   Debaser run                     as reported │
│ To   mini  pane 1039 Cross-machine messages                      │
├──────────────────────────────────────────────────────────────────┤
│ rsync is missing in the image. Shall I continue without it, or   │
│ should I wait until the image has been rebuilt?                  │
│ cut, 1,834 characters                                            │
│                                                                  │
│ [ Allow both directions ] [ Refuse ]                    [ More ] │
╰──────────────────────────────────────────────────────────────────╯
```

- `open` is the identifier of the question, so the card opens by itself once per viewer, without the keys, on every machine. It stays set while the question waits, also on the other pages.
- A new question comes to the front, whatever page is shown. The one on the card stays until it is answered or gone. After each answer, the next machine has its turn. At most five questions per machine are listed.
- Shows up to 240 characters. Line breaks appear as spaces. The Trick wraps the text and says when it is cut.
- A decision applies only to the question that was drawn: its buttons carry its identifier, and Corgi ignores presses for a second after `open` changes.
- When a decision could not be saved, the card says why.
- `[ More ]` leads to the other pages, `[ Question ]` there leads back.

## Other pages

```text
╭──────────────────────────────────────────────────────────────────╮
│ Messages from machines                                         × │
│ [ Machines ] [ Permissions ] [ Allow in advance ]                │
├──────────────────────────────────────────────────────────────────┤
│ ○ laptop  off                                        [ Enable  ] │
│ ● tower   connected                                  [ Disable ] │
╰──────────────────────────────────────────────────────────────────╯
```

- **Machines**: each registered machine with its state, reason and buttons `[ Enable ]` or `[ Disable ]`, `[ Try now ]`. When Corgi's entry for an enabled machine changed or is gone, the page says so and offers both buttons. The last error of the Trick is shown on top. A disabled machine that has not heard of it yet shows "turning off". At most three can be enabled.
- **Permissions**: permissions with `[ Revoke ]`, refusals with `[ Lift ]`.
- **Allow in advance**: for runs while the user is away. All sessions of a machine may write to one session: choose an enabled machine, then a session on another machine, then `[ Allow ]`. Says how many refusals remain in force for that session.

Corgi scrolls long pages. The buttons for the pages are on top, so that a list cannot push them out of sight. `[ Next ]` appears only when a list has more parts than a card may have (256, which is about 55 sessions). Values stand in fixed columns, actions at the right edge. The current page is a button too, in bold: Corgi focuses the first button when the card opens, and keeps the focus on the one that was pressed. Every button in a list has a `slot` of its own, so that the focus stays on it when rows come and go.

## Popover card of a home session

One line per enabled machine: `○ Messages from tower [ Allow  ]`, or `● Messages from tower [ Revoke ]`. If the click could not be saved, the card of the symbol opens on the page "Permissions" with the reason.

## Widths

Corgi shortens text that is too wide. Because the card has to say itself when a text is cut, every character counts as two cells unless it surely takes one, and labels are cut to the room that is left.

## When the Trick is stopped

Corgi removes all of its drawings, including `⇄`. **Settings → Tricks** shows the reason. Senders see that messages are not being collected.
