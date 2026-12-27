# Deep Review Findings

**Date:** 2026-12-25
**Branch:** 001-cross-machine-messages
**Rounds:** 3
**Gate Outcome:** PASS (no critical or important finding is open)
**Note:** The four fixes of round 3 are covered by new tests, but no reviewer has checked them, since the review ends after three rounds.
**Invocation:** quality gate after implementation

Reviewed: `tricks/cross-messages/`, `skills/corgi-messages/`, and the changes to `skills/corgi-recall/`, `README.md` and `.claude-plugin/`. Spec compliance before the review: 98%.

## Reviewers

| Reviewer | Round | Critical | Important | Minor | Notable |
|---|---|---|---|---|---|
| Correctness | 1 | 0 | 9 | 7 | 1 |
| Architecture and idioms | 1 | 0 | 3 | 11 | 1 |
| Security | 1 | 2 | 7 | 2 | 0 |
| Production readiness | 1 | 0 | 8 | 3 | 0 |
| Test quality | 1 | 0 | 10 | 10 | 1 |
| Security and specification | 2 | 1 | 3 | 1 | 0 |
| Correctness and robustness | 2 | 0 | 3 | 3 | 0 |
| Changes since round 2 | 3 | 0 | 1 | 3 | 0 |

Several findings of round 1 describe the same problem. The numbers are as reported.

Not used: goal alignment (no pull request), CodeRabbit (it reviews committed changes only, and nothing was committed), Copilot (turned off), Codex (turned on, but the review command has no steps for running it).

## Critical findings, all fixed

| # | Problem | Solution |
|---|---|---|
| 1 | The card showed the start and length of a text as the remote machine announced them. Another text could then be delivered, since only a hash from the same machine was compared. | Hash, length and first 400 characters of the delivered text must match the announcement. |
| 2 | Invalid senders of any length were stored in the journal and in memory. Corgi would have stopped the Trick at 128 MiB, and again after each restart. | Announcements with invalid fields are refused and not kept. The journal takes only checked values. |
| 3 | Standard error of `ssh` was read without a limit, so one machine could use up the CPU limit (round 2). | 64 KiB per hour, then the connection is closed. |

## Important findings, all fixed

**Delivery**

- A machine that was away or silent held back messages of other machines for the same session. Now each machine has its own queue per target.
- With more than 500 waiting messages, a later one could overtake an earlier one.
- With an unreadable journal, a message could be delivered twice (round 2).
- `journal.mjs` did not notice when only part of a line was written.
- The minute of grace for a missing pane also ran while its machine was away.
- An outcome that could not be stored on a full disk was never asked for again (round 2).
- Notices to senders counted as sent although Corgi had sent nothing.

**Connection**

- `serve` did not notice that Corgi on its machine stopped or came back.
- `serve` ended with SIGABRT after a bad frame. This was also reported by another session. Threads could end unnoticed.
- One machine could crash or disconnect `serve` on another one, through session names with half surrogates or lists that are too long.
- Turning off counted as done without a confirmation.
- Floods of frames had no limit, and a connection that ended early was opened again every five seconds.
- With a full disk, neither the Trick nor `serve` started, and nobody was told why.

**User interface**

- A click that failed ended the Trick for good, for example when a pane had just closed.
- While a question was waiting, the panel could not be opened.
- A click could decide about a question that had just replaced another one.
- Invisible characters could carry a text past the user.
- Text could be cut off at the edge of the card without a note, and buttons were missing in rows with long names (round 2).
- One machine could hide the questions of others and use up the storage for decisions.
- A new question from another machine could replace the one on the card while the user was reading it. The fix of round 2 had caused this (round 3).
- An enabled machine whose entry in Corgi had changed looked as if it had never been enabled.
- `corgi-msg list` showed names from other machines without saying that they are no instructions.

**Cost**

- Each report from Corgi compared every waiting message with every decision. Up to 31% of a core was measured, the limit is 10%.
- `serve` read all statuses of a week every second.

**Tests**

- Two tests failed at random. The fake Corgi was more forgiving than the real one.
- Missing tests for: order during a delivery, a permission revoked while the text is on its way, machines that never answer, the end of refusals, outcomes without an error name, pings, and most of `main.mjs`.

## Minor findings

Fixed, except for these:

- **Pane instead of conversation:** `corgi.message` accepts only a pane. If the user clears the conversation in the moment between the last report from Corgi and the delivery, the text reaches the new conversation. A complete solution needs a change in Corgi.
- **100-message test:** it runs the clock 60 times faster, which also shortens the time for connecting to 0.75 seconds. It could fail on very slow computers.
- **`corgi list` on busy remote machines:** when only states change, it runs about every ten seconds.

## Notable observations

- Rules for texts and identifiers exist in JavaScript and in Python. The tests of both read the same examples (`cleaning.json`), and a comparison of 1.3 million inputs in round 2 found no difference.
- Some scenarios can only be checked with real machines and are open in [validation.md](validation.md).

## Tests after each round

| Round | JavaScript | Python | Status |
|---|---|---|---|
| before | 96 | 34 | passed |
| 1 | 149 | 50 | passed |
| 2 | 154 | 51 | passed |
| 3 | 156 | 52 | passed |

## Spec coverage after the fixes

FR-001 to FR-015 and FR-017 to FR-035 still have code and passing tests. FR-016 (handovers) is text in a skill and is checked by quickstart scenario 14. No requirement was dropped by a fix.
