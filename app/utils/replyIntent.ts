// Fast path only for clear drafting intent. Ambiguous language stays with Kai's tools.
export function suggestsReplies(text: string, imageCount: number, fresh: boolean) {
  const value = text.trim().toLowerCase();
  if (!value) return fresh && imageCount === 1;
  if (!imageCount || value.length > 160 || /\b(?:don't|dont|not|no|why|should i even|analy[sz]e|advice|read|explain|mean|one reply|just one|single reply)\b/.test(value)) return false;
  return /^(?:what (?:do|should|can) i (?:say|reply|text|send|respond)(?: back)?|how (?:do|should|can) i (?:reply|respond)|(?:give me |some |suggest )?(?:replies|reply options|responses|options)|reply)(?:[?!. ]*)$/.test(value)
    || /^(?:(?:keep|make) (?:it|this) )?(?:(?:very|more|less|a bit) )?(?:casual|short|chill|playful|warm|dry|flirty|funny|simple|friendly|low[- ]key|natural|direct|hinglish)(?: (?:replies|reply|options))?[.! ]*$/.test(value);
}

export function pendingDraftIntent(text: string) {
  const value = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (/^(?:nvm|never ?mind|stop|cancel)(?: (?:the )?(?:replies|options|draft|generating))?$/.test(value)) return "cancel";
  if (/^(?:wait[ ,]+)?(?:that['’]?s|that was|this is) (?:my|her|his|their) (?:message|text)\b/.test(value)) return "recheck";
  if (value.includes("?") || value.length > 220) return "chat";
  const command = value.replace(/^(?:(?:actually|wait|no|pls|please)[ ,]+)+/, "");
  if (/^don['’]?t (?:make (?:it|them)|include|mention|say|flirt|ask)\b/.test(command)) return "replace";
  if (/^(?:keep|make) (?:it|them|the replies|the options) (?:more |less |a bit )?(?:casual|short(?:er)?|chill|light|playful|warm|dry|flirty|funny|simple|friendly|low[- ]key|natural|direct|hinglish|softer|subtle|polite|brief)\b/.test(command)) return "replace";
  if (/^(?:(?:less|more) (?:flirty|casual|direct)|(?:in|use) (?:hinglish|hindi|english))\b/.test(command)) return "replace";
  return "chat";
}

export const editingSelection = (text: string) => /^(?:please |can you |could you )?(?:remove|drop|delete|unquote|shorten|rewrite|rephrase|change|make (?:it|this|that)|no emojis?|more like this)\b/i.test(text.trim());
