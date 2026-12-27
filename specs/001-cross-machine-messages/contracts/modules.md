# Contract: Interfaces Between the Modules

Names and types for all tasks in `tricks/cross-messages/`. Data types are those of [data-model.md](../data-model.md), frames those of [protocol.md](protocol.md). `clock` is `{ now(): number, after(ms, fn): cancel }` everywhere.

## format.mjs

```ts
isMachineName(value: unknown): boolean
isConversation(value: unknown): boolean
isMessageId(value: unknown): boolean
isPane(value: unknown): boolean
cleanName(value: unknown): string              // one line, at most 60 characters
cleanText(value: string): string               // without control and invisible characters
cardText(preview: string, chars: number): { text: string, cut: boolean }   // 240 characters
render(message: { machine, pane, name, conversation, text }, receiver: "home" | "remote"): string
```

## journal.mjs

```ts
openJournal(folder: string, clock): Journal    // never throws; turns "delivering" into "unknown", then compacts

Journal.failing: string                        // why it cannot be read or written, or ""
Journal.check(): void                          // tries again
Journal.remember(entry: JournalEntry): void    // in memory only

Journal.get(machine, id): JournalEntry | null
Journal.append(entry: JournalEntry): void      // on disk when it returns, throws if that fails
Journal.addContact(machine, from, to): void
Journal.hasContact(machine, from, to): boolean
Journal.deliveredSince(machine, time): number[]
Journal.isFull(machine): boolean
Journal.compact(keepContact: (contact) => boolean): void
```

## link.mjs

```ts
sshCommand(profile, corgiStateFolder): string[]
classify(stderr: string): "login" | "network"
isPrivate(folder: string): boolean
createLink({ profile, script, clock, spawn, corgiState, onFrame(frame), onState(state) }): Link

Link.state: { phase: "off" | "connecting" | "collecting" | "retrying" | "login" | "turning-off",
              reason: string, next: number | null }
Link.start(): void
Link.send(frame): boolean                      // false when not collecting
Link.retryNow(): void
Link.turnOff(): Promise<boolean>               // true when the machine confirmed it, false when stopped before
Link.stop(): void                              // ends the process, without "off"
```

`script` is the content of `corgi-msg`. `spawn(argv)` returns a child process; tests start `serve` locally with it.

## router.mjs

```ts
createRouter({ clock, journal, store, homeName, deliverHome(pane, text), link(machine), onChange() }): Router

await Router.load()                            // before anything else
Router.compact(): void                         // daily

// Input
Router.setHomeSessions(sessions: SessionEntry[]): void
Router.setMachines(enabled: string[]): void
Router.receive(machine, frame): void
Router.disconnected(machine): void

// Decisions, called from ui.mjs only
Router.questions(): Question[]                 // { id, from, to, preview, chars, error }
Router.allow(questionId): Promise<boolean>     // false when it was not taken, see problem
Router.refuse(questionId): Promise<boolean>
Router.permissions(): Permission[]
Router.refusals(): Refusal[]
Router.allowMachine(machine, target): Promise<boolean>
Router.revoke(permissionId): Promise<boolean>
Router.lift(refusalId): Promise<boolean>
Router.problem: string                         // why the last decision was not taken, or ""
Router.machinePermission(machine, target): Permission | null
Router.refusalsFor(machine, target): number
Router.sessions(): SessionEntry[]              // all known, for the panel
Router.notes(machine): string[]                // reasons for the panel, for example "journal full"
```

`store` is `{ get(key, fallback), set(key, value) }`, which is `corgi` in the Trick. `deliverHome` rejects with Corgi's error name as message.

## ui.mjs

```ts
createUi({ corgi, router, machines, homeName, clock }): Ui

Ui.draw(): void                                // title item, card, panel
Ui.popover({ agent, ui }): void                // for "ui:agent.popover"
```

`machines` comes from `main.mjs`: `{ list(): { name, active, state }[], full(): boolean, problem(): string, enable(name), disable(name), retryNow(name) }`. `active` machines are enabled and connected or trying to be. `state.phase` can also be `changed`.

## corgi-msg (Python)

```python
class Store:                                   # one state folder
    def accept(self, message: dict) -> dict    # assigns seq and id
    def waiting(self) -> list[dict]            # by seq
    def text(self, id: str) -> str | None
    def finish(self, id: str, state: str, reason: str) -> None
    def statuses(self, conversation: str) -> list[dict]
    def directory(self) -> dict
    def last_collected(self) -> int | None

def own_session() -> dict                      # pane, conversation, name; raises Refused with code 5
def run_corgi(args, text=None, timeout=45, fallback="DeliveryUnknown") -> str   # raises CorgiError(name)
```
