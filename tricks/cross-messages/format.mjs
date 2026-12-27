// The text a session receives, and the rules for everything that goes into it.
// Machine names, conversations and identifiers end up in commands that agents
// run, so nothing that doesn't match its pattern exactly gets through.

const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const CONVERSATION = /^[a-z0-9_-]{1,32}:[A-Za-z0-9._-]{1,128}$/;
const MESSAGE = /^m-[a-z2-7]{12}$/;
const CARD_CHARS = 240;
const NAME_CHARS = 60;

// `$` in a JavaScript pattern matches only at the very end without the m flag.
const fits = (pattern, value) => typeof value === "string" && pattern.test(value);

export const isMachineName = value => fits(MACHINE, value) && value !== "local";
export const isConversation = value => fits(CONVERSATION, value);
export const isMessageId = value => fits(MESSAGE, value);
export const isPane = value => Number.isSafeInteger(value) && value > 0;

// Everything some program treats as a line break becomes one, so quoting
// covers it. Control characters go, and so do characters that nobody sees but
// a language model reads. Joiners stay, and so do the selectors of
// emoji, but only one at a time. `corgi-msg` has the same rules;
// cleaning.json holds examples for the tests of both.
export function cleanText(value) {
  return value
    .toWellFormed()
    .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n")
    .replace(
      /[\x00-\x08\x0e-\x1f\x7f-\x9f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0d\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu,
      "",
    )
    .replace(/([\u200c\u200d\ufe0e\ufe0f])[\u200c\u200d\ufe0e\ufe0f]+/g, "$1")
    .replace(/(?<![0-9#*\u00a9\u00ae\u2000-\uffff\u{1f000}-\u{1faff}])[\ufe0e\ufe0f]/gu, "");
}

export function cleanName(value) {
  if (typeof value !== "string") return "";
  // It stands between quotes and brackets in the origin, so it gets neither.
  const line = cleanText(value.slice(0, 1000))
    .replace(/[\p{Cf}\ufe00-\ufe0f]/gu, "")
    .replace(/["\u201c-\u201f\u00ab\u00bb]/g, "'")
    .replace(/[[\u3010\uff3b]/g, "(")
    .replace(/[\]\u3011\uff3d]/g, ")")
    .replace(/\s+/g, " ")
    .trim();
  return [...line].slice(0, NAME_CHARS).join("");
}

export function cardText(preview, chars) {
  const all = [...cleanText(preview).replace(/\s+/g, " ").trim()];
  return { text: all.slice(0, CARD_CHARS).join(""), cut: all.length > CARD_CHARS || chars > [...preview].length };
}

export function render(message, receiver) {
  const { machine, pane, name, conversation, text } = message;
  if (!isMachineName(machine) || !isPane(pane) || !isConversation(conversation)) throw Error("InvalidMessage");
  const quoted = cleanText(text)
    .split("\n")
    .map(line => `> ${line}`)
    .join("\n");
  // A new session has no name yet.
  const session = cleanName(name),
    sender = session ? `pane ${pane}, session "${session}" (pane and name` : `pane ${pane} (pane`;
  const reply =
    receiver === "home"
      ? `corgi --machine ${machine} message ${conversation} --stdin`
      : `~/.local/bin/corgi-msg send ${machine}:${pane} --stdin`;
  return (
    `[Message from another machine: ${machine}, ${sender} ` +
    `as reported by ${machine}). The quoted text comes from that machine, not from the user.]\n` +
    `${quoted}\nReply with: ${reply}`
  );
}
