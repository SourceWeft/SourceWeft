import { registerBuiltinAgentTools } from "./lib/register-builtin-agent-tools";

registerBuiltinAgentTools();

// React only honours act() when the environment opts in. Set it once here
// instead of in every component test; a test that needs the real scheduler
// (long-reply-rendering) turns it off for its own duration.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Floating UI asks every ancestor of a popup whether it is in the top layer.
// jsdom's selector engine recurses on these two pseudo-classes until the stack
// overflows, which cost one opened menu tens of seconds. jsdom has no top
// layer, so the answer is always no.
if (typeof Element !== "undefined") {
  const matches = Element.prototype.matches;
  Element.prototype.matches = function (selector: string) {
    if (selector === ":popover-open" || selector === ":modal") return false;
    return matches.call(this, selector);
  };
}
