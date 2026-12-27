# Feature Specification: Messages Between Sessions on Different Machines

**Feature Branch**: `001-cross-machine-messages`

**Created**: 2026-12-24

**Status**: Draft

**Input**: Brainstorm "Messages Between Sessions on Different Machines" (corgi-specs `brainstorm/26-cross-machine-messages.md`): remote agent sessions leave messages in an outbox, a Corgi Trick on the home machine collects them over SSH, marks where they came from, asks once at first contact and delivers them.

## Purpose

An agent session on a remote machine can be messaged from the home machine, but it cannot write back. A stuck unattended run has to leave a file and wait until somebody looks. Two sessions on different machines cannot ask each other anything. This feature lets every session message every other session, whichever machine they run on, without giving a remote machine any other access.

**Terms**

- **Home machine**: the computer where the feature runs (for example the user's laptop). It can connect to the others.
- **Remote machine**: a machine that the home machine's Corgi knows (for example a sandbox). It may be unable to connect to anything.
- **Session**: an agent running in a Corgi pane.
- **Permission**: The user's OK for messages between two sessions, or from a whole machine to one session.

## Clarifications

### Session 2026-12-24

- Q: Who may grant a permission on the home machine: only the user, or also an agent session running there? → A: Only the user, through Corgi's interface.
- Q: When the user refuses a first contact, what happens to later messages from the same sender to the same target? → A: The refusal lasts as long as both conversations do. Later messages are refused without asking.
- Q: Where does a waiting first contact appear in Corgi? → A: As a card in the corner of the pane area, visible in every workspace, with "Allow" and "Refuse". (First limited to workspaces of the home machine, because Corgi drew cards only there. Since title items can have a card, it appears on every machine, see FR-033.)
- Q: If the user allows a whole remote machine to write to one session, may that session also answer the senders without a new question? → A: Yes, but only sessions on that machine that already wrote to it.
- Q: How long does the feature keep the text of a message once it is delivered, refused, failed or expired? → A: The text is deleted once the outcome is final. Only the status stays for seven days.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A stuck run asks its coordinator (Priority: P1)

An unattended run in the sandbox needs a decision or a missing tool. It messages the coordinator session on the home machine. The user allowed that machine to write to the coordinator when starting the run, so the message arrives without a question, and the coordinator answers.

**Why this priority**: This is the need that started the feature. Without it, a blocked run waits until the user notices.

**Independent Test**: Allow a remote machine to write to one home session, detach every viewer, send a message from a session on that machine, and check that the home session receives it with its origin and can answer.

**Acceptance Scenarios**:

1. **Given** the machine is enabled and allowed to write to the coordinator, **When** a remote session messages the coordinator, **Then** the coordinator receives the full text as a prompt, marked with the machine and pane it came from.
2. **Given** the same setup and no attached viewer, **When** a remote session messages the coordinator, **Then** the message arrives all the same.
3. **Given** the coordinator received such a message, **When** it uses the reply command shown in it, **Then** the answer reaches the session that asked.
4. **Given** the coordinator is waiting on a prompt of its own, **When** a message arrives for it, **Then** the message waits and is delivered once the coordinator can take it.

---

### User Story 2 - First contact between two sessions (Priority: P1)

The user works in a remote session and wants it to ask a home session something. The two have never exchanged a message. The user sees who wants to write to whom and what the message says, and allows or refuses it once.

**Why this priority**: This makes messages useful outside coordinated runs, and it is the main protection against a remote agent that was tricked into writing to home sessions.

**Independent Test**: Send a message between two sessions without permission, check that nothing is delivered before the decision, then allow it and check that this message and later ones in both directions arrive without another question.

**Acceptance Scenarios**:

1. **Given** two sessions without permission, **When** one messages the other, **Then** the user sees the sending machine, pane and session, the target and the start of the text on a card, whichever workspace is open, and nothing is delivered yet.
2. **Given** a waiting first contact, **When** the user allows it, **Then** the message is delivered, and later messages between the two arrive without a question in both directions.
3. **Given** a waiting first contact, **When** the user refuses it, **Then** the message is not delivered and the sender is told it was refused.
4. **Given** a refused first contact, **When** the same session messages the same target again, **Then** the message is refused without asking the user.
5. **Given** nobody is there to decide, **When** a first contact arrives, **Then** it waits, and messages between allowed sessions continue.

---

### User Story 3 - Find a session to write to (Priority: P2)

A session does not know the pane number of the session it needs. It lists the sessions it can address and picks one by name.

**Why this priority**: Without it, the user has to look up and pass on pane numbers. Runs that were given an address work without it.

**Independent Test**: Run the lookup in a remote session and compare the result with the sessions running on the other machines.

**Acceptance Scenarios**:

1. **Given** an enabled machine, **When** a session on it lists addressable sessions, **Then** it sees machine, pane number, name and state of each, and no folders, conversation IDs or contents.
2. **Given** a machine that is not enabled, **When** a session on it lists sessions, **Then** it sees none and is told that messaging is off for this machine.

---

### User Story 4 - Know what happened to a message (Priority: P2)

A sender can tell whether its message was delivered, is still waiting or failed. The user can tell whether messaging works.

**Why this priority**: The feature must never lose a message silently. An unattended run needs to know whether to keep waiting.

**Independent Test**: Stop the feature on the home machine, send a message and check its status, then start the feature again and check that the message arrives exactly once and its status changes.

**Acceptance Scenarios**:

1. **Given** the home machine is asleep, offline or has the feature stopped, **When** a session sends a message, **Then** the command says that the message is waiting and that the home machine has not collected messages recently.
2. **Given** a waiting message, **When** the home machine is back, **Then** the message is delivered exactly once.
3. **Given** a target session that has ended, **When** a message is sent to it, **Then** the sender is told that the session no longer exists.
4. **Given** the connection to an enabled machine cannot be opened, **When** the user looks at Corgi on the home machine, **Then** the user sees which machine is affected and why.
5. **Given** a message with a final outcome, **When** its sender asks for the status within seven days, **Then** it sees the outcome, and the text is no longer stored on any connected machine.

---

### User Story 5 - Messages between two remote machines (Priority: P3)

A session on one remote machine messages a session on another. The home machine passes the message on, under the same rules.

**Why this priority**: It completes "every session to every session", but most exchanges involve the home machine.

**Independent Test**: Enable two remote machines, send a message between sessions on them, and check permission, origin and answer.

**Acceptance Scenarios**:

1. **Given** two enabled remote machines and permission, **When** a session on one messages a session on the other, **Then** it arrives marked with the first machine, and the answer finds its way back.
2. **Given** a remote machine that is allowed to write to a session on another remote machine, **When** the allowed session answers a session that wrote to it, **Then** the answer is delivered without a question.
3. **Given** the same permission, **When** the allowed session messages a session on that machine that never wrote to it, **Then** the user is asked as for any first contact.

---

### User Story 6 - Handovers across machines (Priority: P3)

A session hands work to a session on another machine with the existing `corgi-recall` skill. The reply address in the handover works from the receiving machine.

**Why this priority**: Handovers are an established habit. Today their reply address is a bare pane number, which means a different pane on another machine.

**Independent Test**: Hand over a task between machines and answer it with exactly the command in the handover.

**Acceptance Scenarios**:

1. **Given** a handover to a session on another machine, **When** the receiver runs the reply command from it, **Then** the answer reaches the session that sent the handover.

### Edge Cases

- **Text that imitates an origin**: a message whose text contains a fake origin line is still shown with the real machine first, and its text is recognizable as quoted content.
- **Wrong pane claim**: a remote session can claim another pane number of its own machine. The machine in the origin is always correct. The origin says that pane and session name are reported by that machine.
- **Unknown delivery outcome**: when Corgi reports that a message may or may not have arrived, it is not sent again. The sender is told the outcome is unknown.
- **Reused pane number**: a new session in a pane does not inherit the permission of the session that ran there before.
- **Several messages for one session**: they arrive in the order in which their machine collected them, one by one.
- **Flood or reply loop**: messages above the limit per machine wait. Other machines are not affected.
- **Too large**: a message that cannot be delivered because of its size is refused when it is sent, with the limit.
- **Machine disabled with messages waiting**: they are not delivered, and their status says that messaging is off.
- **Same message sent twice by the sender**: both are delivered, since only the sender knows whether that was intended.
- **A message asks the receiving agent for more access**: the feature gives the agent no command to grant it. The user decides in Corgi.
- **Several first contacts at once**: the card shows them one after the other, with the number still waiting.
- **Restart in the middle of a delivery**: the message is either delivered once or reported as unknown.
- **Login needs a person**: the feature never asks for a password or key approval on its own. Messages wait, the user sees the reason and can log in with Corgi's existing reconnect command.

## Requirements *(mandatory)*

### Functional Requirements

**Sending and finding**

- **FR-001**: A session on an enabled remote machine MUST be able to send a text message to a session on the home machine or on another enabled remote machine with one command, given a machine name and a pane number.
- **FR-002**: The command MUST accept the text as input without the shell interpreting it, so that quotes and line breaks stay intact.
- **FR-003**: The home machine MUST have a name that works in addresses from every machine. `local` MUST NOT be needed or accepted for it on a remote machine.
- **FR-004**: The command MUST refuse an empty message, a malformed address and a message above the size limit immediately, and name the reason.
- **FR-005**: A session on an enabled machine MUST be able to list addressable sessions with machine, pane number, name and state. The list MUST NOT contain folders, conversation IDs, account details or contents.

**Delivery**

- **FR-006**: A message with permission MUST be delivered without a further question, whether or not a viewer is attached.
- **FR-007**: Each message MUST be delivered at most once. When the outcome of a delivery is unknown, the message MUST NOT be sent again.
- **FR-008**: A message whose target cannot take it yet (waiting on a prompt, or holding a draft) MUST wait and be delivered when the target can take it.
- **FR-009**: Waiting messages MUST survive a restart of Corgi, of the feature and of the home machine.
- **FR-010**: A message that is not delivered within seven days MUST expire, and the sender MUST be told.
- **FR-011**: Messages from one sender to one target MUST arrive in the order they were sent.

**Origin and replies**

- **FR-012**: Every delivered message MUST begin with an origin added by the home machine: the sending machine, the pane and session name reported by that machine, and the statement that the text comes from another machine.
- **FR-013**: The machine name in the origin MUST come from the connection the message was collected over, never from the message.
- **FR-014**: The message text MUST be set apart from the origin, so that text imitating an origin is recognizable as content.
- **FR-015**: Every delivered message MUST contain a reply command that works unchanged on the receiving machine.
- **FR-016**: The `corgi-recall` skill MUST write a reply address that works from the receiving machine when it hands work to a session on another machine.

**Permission and trust**

- **FR-017**: Messaging MUST be off for every machine until the user enables it on the home machine.
- **FR-018**: A first contact between two sessions MUST wait for the user's decision. The question MUST show the sending machine, pane and session name, the target, and the start of the text, and say when the text is cut.
- **FR-033**: The question MUST appear as a card at the symbol of the feature in Corgi on the home machine, visible in every workspace, also while one of a remote machine is shown, with one button to allow and one to refuse. It MUST NOT take the keyboard focus. It shows one question at a time and the number of others waiting. When the user closes it unanswered, the symbol MUST still show that a question waits. Several messages between the same two sessions MUST cause only one question.
- **FR-019**: Allowing a first contact MUST cover both sessions in both directions.
- **FR-020**: The user MUST be able to allow a whole machine to write to one session in advance, before any message exists.
- **FR-034**: A permission for a whole machine MUST also let the allowed session answer sessions on that machine that have already written to it, without a question. A message from the allowed session to any other session on that machine MUST be a first contact.
- **FR-031**: Only the user MUST be able to grant a permission, through Corgi's interface on the home machine. The feature MUST NOT offer a command for granting one, and its instructions for agents MUST say that agents do not grant permissions.
- **FR-032**: A refusal MUST cover both sessions in both directions and last until one of the conversations ends or the user lifts it. While it lasts, messages between the two MUST be refused without a question. After it is lifted, the next message is a first contact again.
- **FR-021**: A permission MUST belong to the running conversations, not to pane numbers. It MUST stay valid across restarts and end when one of the conversations ends or the user revokes it.
- **FR-022**: The user MUST be able to see all permissions and refusals, revoke each permission and lift each refusal.
- **FR-023**: Settings, permissions and decisions MUST be stored on the home machine only. Nothing a remote machine sends may change them.
- **FR-024**: A remote machine MUST NOT gain any ability other than sending messages, listing sessions as in FR-005 and reading the status of its own messages. In particular it MUST NOT read panes, type into them, change workspaces or run commands on another machine.
- **FR-025**: At most 20 messages per minute MUST be delivered from one machine. Further messages wait.

**Status and errors**

- **FR-026**: The send command MUST report whether the message was accepted and return an identifier. A session MUST be able to ask for the status of its messages: waiting, waiting for permission, delivered, refused, failed, expired or unknown.
- **FR-027**: When a message is refused, fails, expires or has an unknown outcome, the sending session MUST be told by a message, if it still runs.
- **FR-035**: Once the outcome of a message is final (delivered, refused, failed, expired or unknown), the feature MUST delete its text on every machine, on a machine that cannot be reached as soon as it is connected again. The status (identifier, sender, target, times and outcome) MUST be kept for seven days after that and then deleted. Logs MUST NOT contain message texts.
- **FR-028**: The send command and the status MUST say when the home machine has not collected messages for more than two minutes.
- **FR-029**: Corgi on the home machine MUST show for each enabled machine whether its messages are being collected, and otherwise the reason.
- **FR-030**: The feature MUST NOT open a password, passphrase or host-key prompt. After a failed login it MUST wait at least five minutes before the next automatic attempt, and MUST try at once when the user asks for it.

### Constraints

- **C-001**: No change to Corgi. The feature is a Trick on the home machine plus a command on each remote machine, both in this repository.
- **C-002**: The home machine opens every connection, over the SSH access Corgi already uses. Remote machines get no listener and need no outgoing connection.
- **C-003**: The feature stays below Corgi's limits for a Trick: 128 MiB of memory, eight processes and 10% of one CPU core, including its connections. Corgi stops a Trick that exceeds them.
- **C-004**: Connections stay open. The feature does not start new processes at short intervals to check for messages.
- **C-005**: As few parts as possible to install and keep running: nothing on a remote machine runs permanently apart from what the open connection needs.

### Key Entities

- **Message**: identifier, sending machine, pane and session as reported, target machine and pane, text (only until the outcome is final), time sent, status.
- **Permission**: either two conversations (both directions) or a machine and one conversation (the machine may write to it, and it may answer those who wrote); time granted. Exists on the home machine only.
- **Refusal**: two conversations (both directions), time refused. Exists on the home machine only.
- **Machine setting**: whether messaging is enabled for a machine, and the state of its connection.
- **Session entry**: machine, pane number, name and state, as shown to other sessions.

### Out of Scope

- Reading or controlling panes and workspaces on another machine.
- Attachments and files. A message can name a path.
- Messages to headless sessions.
- Native addresses in `corgi message` and delivery by Corgi's daemon (asked in tals/corgi#275).
- Several home machines for one remote machine.
- Replacing log files that unattended runs write.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With permission and an open connection, 95% of messages reach a target that can take them within 10 seconds.
- **SC-002**: In a test with 100 messages, including one restart of the feature and one interrupted connection, every message is delivered exactly once or reported as unknown. None is missing without a status.
- **SC-003**: An unattended run gets an answer from its coordinator while no viewer is attached and the user does nothing.
- **SC-004**: Without permission, no text from a remote machine reaches a session, in all tested cases including imitated origins and changed files on the remote machine.
- **SC-005**: The user decides a first contact with one action, and the same two sessions cause no second question.
- **SC-006**: The feature runs for 24 hours with two enabled machines without being stopped for exceeding Corgi's limits, also when 100 messages arrive at once.
- **SC-007**: Setting up another remote machine takes one documented step per machine besides enabling it.

## Assumptions

- The home machine runs a Corgi build with Tricks. They are not in upstream `main` yet, so this needs a build that includes them.
- Remote machines are already registered in Corgi and reachable without a prompt, or the user logs in with Corgi's reconnect command.
- All software running under the same user on a remote machine is one trust domain. The feature cannot tell which of its sessions really wrote a message.
- Agents on the home machine run as the user. The feature cannot technically stop one that deliberately changes its stored files.
- Messages from the home machine to a remote session keep using Corgi's existing command. The feature does not see them, so writing first from the home machine does not permit an answer. The user allows it in advance (FR-020) or at first contact.
- Messages wait in a private folder of the user on the remote machine. For the sandbox, that folder survives a restart, but a redeploy may lose it.
- A compacted conversation is still the same conversation. A cleared one is a new conversation and needs a new permission.
- One idle connection each to two machines used about 35 MiB and four processes in a test on 2026-12-24.
