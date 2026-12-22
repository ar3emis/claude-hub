'use strict';
// Requests that were cut off are never dropped (2026-12-22): a new message that interrupts a running reply is added to the
// job, it does not replace it. s.openAsks holds what the user asked for and no turn has finished yet. The next turn gets
// them along with the new message; a turn that ends normally clears the list, and so does pressing Stop.
const MAX = 8, LEN = 2000;

// The user's message starts a turn: returns the text for the model (the chat itself shows only what the user wrote).
function begin(s, prompt, own) {
  const open = (s.openAsks || []).filter((x) => x && x.text && x.text !== prompt);
  if (own) s.openAsks = open.concat([{ text: String(prompt).slice(0, LEN), at: Date.now() }]).slice(-MAX);
  if (!own || !open.length || /^\s*\//.test(prompt)) return prompt; // slash commands must stay as typed
  return prompt + '\n\n[Claude Hub: the message above came in while you were still working, or before an earlier request was finished. It is an ADDITION, not a replacement. ' +
    'These earlier requests from the user are not finished yet:\n' + open.map((x, i) => `${i + 1}. ${x.text}`).join('\n') +
    '\nFinish all of them together with the new message. Check what is already done and do not redo it. If the new message changes, answers or cancels an earlier one, the new message wins. At the end say the outcome of each.]';
}
// A turn ended. answered = it gave its final answer; steered = the user interrupted it with a new message.
function end(s, { answered, errored, stopped, steered }) {
  if (answered && !errored) s.openAsks = [];
  else if (stopped && !steered && !s.paused) s.openAsks = []; // Stop means stop; Pause keeps them
}
module.exports = { begin, end };
