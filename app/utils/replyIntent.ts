// Fast path only for clear drafting intent. Ambiguous language stays with Kai's tools.
export function suggestsReplies(text: string, imageCount: number, fresh: boolean) {
  const value = text.trim().toLowerCase();
  if (!value) return fresh && imageCount === 1;
  if (!imageCount || value.length > 160 || /\b(?:don't|dont|not|no|why|should i even|analy[sz]e|advice|read|explain|mean|one reply|just one|single reply)\b/.test(value)) return false;
  return /^(?:what (?:do|should|can) i (?:say|reply|text|send|respond)(?: back)?|how (?:do|should|can) i (?:reply|respond)|(?:give me |some |suggest )?(?:replies|reply options|responses|options)|reply)(?:[?!. ]*)$/.test(value)
    || /^(?:(?:keep|make) (?:it|this) )?(?:(?:very|more|less|a bit) )?(?:casual|short|chill|playful|warm|dry|flirty|funny|simple|friendly|low[- ]key|natural|direct|hinglish)(?: (?:replies|reply|options))?[.! ]*$/.test(value);
}
