# Compliance

FR-001: A session on an enabled remote machine MUST be able to send a text message to a session on the home machine or
  Status: IMPLEMENTED
  Evidence: corgi-msg send(), router.mjs deliver() and attempt(); test "from corgi-msg send to the session", "between two remote machines"; done with real machines

FR-002: The command MUST accept the text as input without the shell interpreting it, so that quotes and line breaks st
  Status: IMPLEMENTED
  Evidence: corgi-msg send() reads standard input only; test_text_stays_as_it_is

FR-003: The home machine MUST have a name that works in addresses from every machine
  Status: IMPLEMENTED
  Evidence: main.mjs start() chooses home_name; corgi-msg send() refuses "local"; test "the home machine's name never equals a registered machine"

FR-004: The command MUST refuse an empty message, a malformed address and a message above the size limit immediately, 
  Status: IMPLEMENTED
  Evidence: corgi-msg send(), exit codes 2 to 4; test_refusals, test_the_size_limit_is_exact

FR-005: A session on an enabled machine MUST be able to list addressable sessions with machine, pane number, name and 
  Status: IMPLEMENTED
  Evidence: router.mjs sendDirectory(), corgi-msg list_sessions(); test "a machine sees the sessions elsewhere, and only what it may see"

FR-006: A message with permission MUST be delivered without a further question, whether or not a viewer is attached.
  Status: IMPLEMENTED
  Evidence: router.mjs judge() and work(), no viewer involved; done without a viewer on 2026-12-26

FR-007: Each message MUST be delivered at most once
  Status: IMPLEMENTED
  Evidence: router.mjs attempt() writes the journal before the delivery, journal.mjs load() turns interrupted ones into unknown; test "a restart in the middle of a delivery"

FR-008: A message whose target cannot take it yet (waiting on a prompt, or holding a draft) MUST wait and be delivered
  Status: IMPLEMENTED
  Evidence: router.mjs LATER, later() and takeSessions(); tests "nothing is tried while the session waits on a prompt", "a session with a draft is tried less and less often"

FR-009: Waiting messages MUST survive a restart of Corgi, of the feature and of the home machine.
  Status: IMPLEMENTED
  Evidence: corgi-msg Store.accept() with fsync, journal.mjs; test "a message sent while nobody collects arrives after the next start"

FR-010: A message that is not delivered within seven days MUST expire, and the sender MUST be told.
  Status: IMPLEMENTED
  Evidence: router.mjs judge(), corgi-msg expire() and tell_now(); tests "messages expire after seven days", test_a_message_nobody_collects_expires

FR-011: Messages from one sender to one target MUST arrive in the order they were sent.
  Status: IMPLEMENTED
  Evidence: router.mjs work() with one queue per sender machine and target, held in announced(); tests "messages arrive in order", "a message that had to stay behind is not overtaken"

FR-012: Every delivered message MUST begin with an origin added by the home machine: the sending machine, the pane and
  Status: IMPLEMENTED
  Evidence: format.mjs render(); test "a message to a home session names its origin and how to reply"

FR-013: The machine name in the origin MUST come from the connection the message was collected over, never from the me
  Status: IMPLEMENTED
  Evidence: main.mjs connect() passes its own name to router.receive(); test "no hostile value in a message"

FR-014: The message text MUST be set apart from the origin, so that text imitating an origin is recognizable as conten
  Status: IMPLEMENTED
  Evidence: format.mjs render() quotes every line; test "a text that imitates origin and reply line stays quoted"

FR-015: Every delivered message MUST contain a reply command that works unchanged on the receiving machine.
  Status: IMPLEMENTED
  Evidence: format.mjs render(); tests in format.test.mjs; both forms done with real machines

FR-016: The corgi-recall skill MUST write a reply address that works from the receiving machine when it hands work to 
  Status: IMPLEMENTED
  Evidence: skills/corgi-recall/SKILL.md, section "To a session on another machine", with home.json from main.mjs announce()

FR-017: Messaging MUST be off for every machine until the user enables it on the home machine.
  Status: IMPLEMENTED
  Evidence: main.mjs isEnabled(); test "nothing is connected until the user enables a machine in the panel"

FR-018: A first contact between two sessions MUST wait for the user's decision
  Status: IMPLEMENTED
  Evidence: router.mjs judge() and questions(), ui.mjs question(); tests "a first contact waits, is asked once", "the longest card stays within its limits and says that it is cut"

FR-033: The question MUST appear as a card at the symbol of the feature in Corgi on the home machine, visible in every
  Status: IMPLEMENTED
  Evidence: ui.mjs draw(), the card of the title item with open and note; tests "the card shows who writes to whom, and decides once", "a new question comes to the front"

FR-019: Allowing a first contact MUST cover both sessions in both directions.
  Status: IMPLEMENTED
  Evidence: router.mjs answer() and pairKey(); test "a first contact waits, is asked once and covers both directions"

FR-020: The user MUST be able to allow a whole machine to write to one session in advance, before any message exists.
  Status: IMPLEMENTED
  Evidence: ui.mjs popover() and allowPage(), router.mjs allowMachine(); done with a real machine

FR-034: A permission for a whole machine MUST also let the allowed session answer sessions on that machine that have a
  Status: IMPLEMENTED
  Evidence: router.mjs allowed() and arrived(), journal.mjs contacts; test "between two remote machines, with an answer to those who wrote"

FR-031: Only the user MUST be able to grant a permission, through Corgi's interface on the home machine
  Status: IMPLEMENTED
  Evidence: router.mjs has no frame that decides, corgi-msg has no such command, skills/corgi-messages/SKILL.md section "Permissions"; test "no frame changes settings, permissions or refusals"

FR-032: A refusal MUST cover both sessions in both directions and last until one of the conversations ends or the user
  Status: IMPLEMENTED
  Evidence: router.mjs refuse(), judge() and lift(); tests "a refusal covers both directions", "a refusal ends with its conversation"

FR-021: A permission MUST belong to the running conversations, not to pane numbers
  Status: IMPLEMENTED
  Evidence: router.mjs partyKey(), judge() and endDecisions(); tests "a new conversation in the same pane has no permission", "a permission survives a restart and a pause". Corgi takes only a pane from a Trick, so the conversation is compared right before the delivery, see research.md

FR-022: The user MUST be able to see all permissions and refusals, revoke each permission and lift each refusal.
  Status: IMPLEMENTED
  Evidence: ui.mjs permissionsPage(); test "permissions and refusals can be seen and ended, page by page"

FR-023: Settings, permissions and decisions MUST be stored on the home machine only
  Status: IMPLEMENTED
  Evidence: router.mjs load() and save() with corgi.get and corgi.set; test "no frame changes settings, permissions or refusals"

FR-024: A remote machine MUST NOT gain any ability other than sending messages, listing sessions as in FR-005 and read
  Status: IMPLEMENTED
  Evidence: router.mjs receive() knows only hello, sessions, message, text and result; test "unknown frames and unrequested answers have no effect"

FR-025: At most 20 messages per minute MUST be delivered from one machine
  Status: IMPLEMENTED
  Evidence: router.mjs overLimit(); tests "the 21st message within a minute waits", "the limit per minute holds over a restart"

FR-026: The send command MUST report whether the message was accepted and return an identifier
  Status: IMPLEMENTED
  Evidence: corgi-msg send() and show_status(); test_json, test_only_the_own_conversation

FR-027: When a message is refused, fails, expires or has an unknown outcome, the sending session MUST be told by a mes
  Status: IMPLEMENTED
  Evidence: corgi-msg tell() and tell_now(); test_one_notice_per_bad_outcome

FR-035: Once the outcome of a message is final (delivered, refused, failed, expired or unknown), the feature MUST dele
  Status: IMPLEMENTED
  Evidence: corgi-msg finish() and clean(), journal.mjs clean() and compact(); tests "texts, previews and names are never stored", "neither the Trick nor corgi-msg logs a text"

FR-028: The send command and the status MUST say when the home machine has not collected messages for more than two mi
  Status: IMPLEMENTED
  Evidence: corgi-msg away(); test_says_when_the_home_machine_is_away in the tests of send and status

FR-029: Corgi on the home machine MUST show for each enabled machine whether its messages are being collected, and oth
  Status: IMPLEMENTED
  Evidence: ui.mjs machinesPage(), router.mjs notes(); tests "machines can be enabled, disabled and tried again", "a note from the router also turns the title item hot"

FR-030: The feature MUST NOT open a password, passphrase or host-key prompt
  Status: IMPLEMENTED
  Evidence: link.mjs sshCommand() with BatchMode, LOGIN_WAIT and retryNow(); tests "ssh can neither ask, nor become Corgi's shared login", "a failed login waits five minutes, unless the user asks"
