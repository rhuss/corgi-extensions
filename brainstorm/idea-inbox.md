# Idea Inbox

Ideas captured from code reviews for future brainstorming.

### deliver-to-conversation

- **Source**: deep-review
- **Date**: 2026-12-25
- **Reference**: 001-cross-machine-messages
- **Summary**: `corgi.message` in a Trick accepts only a pane. If its conversation is cleared in the moment before a delivery, the text reaches a conversation without permission. Ask upstream for a conversation as target.

> `corgi message` on the command line already accepts `PROVIDER:SESSION` and checks it again before typing. The Trick interface does not, and starting the command per message would exceed the CPU limit of a Trick.

### shared-rules-two-languages

- **Source**: deep-review
- **Date**: 2026-12-25
- **Reference**: 001-cross-machine-messages
- **Summary**: The patterns for conversations and identifiers and several limits exist in JavaScript and in Python. Only the cleaning of texts has shared examples (`cleaning.json`).

> When the two sides disagree, a message is refused as damaged. Shared examples for the patterns would show that in the tests.

### manual-release-checks

- **Source**: deep-review
- **Date**: 2026-12-25
- **Reference**: 001-cross-machine-messages
- **Summary**: Delivery without a viewer, real SSH logins, 1Password, handovers and long runs can only be checked by hand. Decide whether the quickstart becomes a checklist for each release.

> Passing tests say nothing about these points, and fakes differ from Corgi, as the review showed.
