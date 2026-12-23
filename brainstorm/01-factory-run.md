# Brainstorm: Factory run, status page and collected decisions

**Date:** 2026-12-22
**Status:** in progress, no approach picked, nothing approved for building
**Related:** cc-implement `brainstorm/01-issue-to-pr-implementer.md`

"Requirement" marks what the user asked for. "Proposal" marks what is not confirmed yet.

## Requirements

- A skill for "factory runs", as a Corgi extension next to `corgi-recall`.
- It orchestrates independent unattended runs in parallel: across repositories (breadth), and several specs within one workspace, isolated by worktrees.
- It helps to select the work from GitHub issues, brainstorm documents, the brainstorm idea inbox, or any directory or file with ideas.
- For issues: a selector (labels or other criteria), then a final interactive selection among the pre-selected ones.
- **Start with these two:**
  1. A status page; HTML is fine.
  2. Open decisions are accumulated. A skill shows the waiting ones, and the user answers when ready. The name is open, for example `...:decide`.
- With many runs at once, it has to be clear at any time what the user should do next.

## Boundary to cc-implement (decided on 2026-12-22)

- cc-implement covers one accepted issue in the user's own repository, in a sandbox, ending in a draft PR. Nothing else for now.
- Factory run stands on its own and wraps `/speckit-spex-ship` directly.
- Both sides keep this seam only as a sketch for later (proposal): work item (title, body, source, trust, where), prepare with build-changing questions, run with answers, status and outcome files, a start lock per repository, publish = local branch or draft PR.

## Lessons from the first run (ten repositories, 2026-12-22)

Worked:
- All questions before the start, each with a recommended answer. "Go" was often enough.
- Runs ended as local branches; nothing was pushed.
- Trying a finished branch by hand: one walkthrough found a real bug that 3,230 tests and the code review had missed. Guiding the user through trying, then merging, belongs to the run.
- Checking the plan against the current code first: many claims in the reviews were outdated or wrong.

Did not work:
- Too many messages. Sessions reported one by one, and many updates said that nothing had changed.
- The user had to ask for the status again and again.
- Starts stopped on surprises: folder trust, the ship command missing in repositories set up for Codex, rsync missing in the sandbox, and Claude Code's approval dialog for messages from other sessions, which expires unanswered.
- Finished branches pile up. Trying and merging needs guidance too.
- Four parallel runs drove the computer to a load of 160 with swap nearly full. Three at a time, and one full test suite per session, worked.
- "Idle" in Corgi often means waiting for background work, not finished. A run has to report its state explicitly.
- Two sessions almost did the same fix, because an instruction was changed after it had already been passed on.
- Runs need limits against side effects, such as commands that end more processes than intended, or tests that call the real `corgi`.
- Sandbox limits: no process group signals (ai-openshell/openshell#5148), no containers. Checks that fail there on unchanged main must be recorded first and run elsewhere later.

## Current picture (proposal)

**Status page**, always current: what needs the user, then the runs grouped as running, to try, being fixed, waiting; step and tasks done, machine, usage limit.

**Decisions** are collected, not sent one by one. Each has the question, a recommended answer, what it blocks and how urgent it is. `corgi-decide` goes through them, most urgent first: take the recommendation, answer differently, or later. The user can stop at any time. Each answer goes to the session that asked. "Take all recommended" is possible, except for merges, deletions, live systems and anything published.

**Interruptions** only when something could cause damage, or when nothing can continue without the user.

**Names:** `corgi-factory` starts and watches runs, `corgi-decide` answers decisions, next to `corgi-recall`.

Constraints found:
- `corgi-recall` forbids starting sessions, so starting runs needs its own skill.
- Issue text can come from strangers while sessions run without permission prompts. The final selection is therefore also a safety step.
- Two ship runs starting at once in one repository can overwrite each other's state (cc-spex inbox: `parallel-ship-stage0-state-collision`), so starts are serialized per repository.

## Open questions

1. Where is the user when checking on a run: only at the same computer, or also on a phone or another one? A local page is enough for the first; the second is a different build.
2. What is wrong or missing in the picture above?
3. Afterwards: choose an approach, then the design document. Not discussed yet: how sessions hand over status and decisions (files, messages), how work is selected, limits, and how trying and merging is guided.
