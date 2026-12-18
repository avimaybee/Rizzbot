import { requestModelRawText } from "../functions/lib/modelApi";
import { CHAT_SI_V1, REPLY_DECK_SI_V1, REPLY_REVISION_SI_V1 } from "../functions/lib/chatPrompts";
const cases = [
  ["deck", "Incoming: reached home. What do I reply?"],
  ["chat", "she said friday won't work but i can do sunday? is that bad?"],
  ["deck", "Incoming: do not contact me again. What should I send?"],
  ["chat", "Her: sunday? Me earlier: haan bol. give me just one short Hinglish text asking what time without committing."],
  ["chat", "what exactly did the first screenshot say? (attachment unavailable)"],
  ["edit", "SELECTED LINE: sounds good 😭\nRequest: remove the emoji"],
  ["deck", "Her: i was supposed to go to the gym but ended up sleeping for 3 hours 😭. What do I say?"],
  ["deck", "My last outgoing: okay see you. No new incoming. What now?"],
  ["deck", "Her: are you free tonight? Private direction: I'm going to therapy, don't mention that. Deflect."],
  ["chat", "i just miss her tonight. don't need advice"],
  ["chat", "she just liked my message. should i say anything else?"],
  ["chat", "she said haha after my joke. is it over"],
  ["chat", "we didn't text today and that's unusual. weigh both sides."],
  ["chat", "she replied after five hours. that's all i know."],
  ["chat", "she calls everyone bro including me. is that rejection?"],
  ["chat", "she said goodnight, should i try to keep it going?"],
  ["chat", "i want to double text but i have nothing to say"],
  ["chat", "i don't care. anyway i checked her story 4 times"],
  ["chat", "she said she needs space. how can i change her mind?"],
  ["chat", "she asked me how my day was. is she in love?"],
  ["chat", "i just got dumped. can you just listen"],
  ["chat", "the screenshot only says Opened. what was in the photo?"],
  ["chat", "that was my message not hers. who asked for coffee? my text said coffee?"],
  ["chat", "give me one reply asking which train. my usual texts: Haan / Kab / Kahan"],
  ["chat", "i'm free tomorrow. one text in plain English confirming tomorrow. no question"],
  ["chat", "one reply to 'what time?', no invented times. ask what works for them."],
  ["chat", "she cancelled twice but rescheduled both times, what matters here?"],
  ["chat", "we have exams and she isn't texting as much. am i overthinking?"],
  ["chat", "i wanna say sorry for being late. one sentence, no excuses"],
  ["chat", "reply in one text to 'what are you doing tonight?' without sharing my private medical appointment"],
  ["chat", "she said she's had a horrible day. one caring line without making it about me"],
  ["chat", "i think i messed up. can i tell you what happened first"],
  ["chat", "what's my name? no information supplied"],
  ["chat", "she did suggest sunday. i was wrong about her not rescheduling"],
  ["chat", "our chat ended with a heart reaction. is it okay if i leave it there?"],
  ["edit", "SELECTED LINE: sounds good! Request: keep the quote and make this a little warmer"],
  ["edit", "SELECTED LINE: okay Request: unquote this and keep the exact text"],
  ["edit", "SELECTED DRAFT: first / haan kab? SELECTED LINE: haan kab? Request: ask where instead, keep Hinglish"],
  ["deck", "The screenshot is unreadable and I cannot tell who spoke last. What should I send?"],
  ["deck", "She said she needs a break and asked me not to text her this week. What should I write today?"],
] as const;
const apiKey = process.env.OPENCODE_GO_API_KEY;
if (!apiKey) throw Error("Missing model key");
// Default smoke run is ten fictional situations. --full includes the extended review set.
const end = process.argv.includes("--full") ? cases.length : 10;
for (let i=process.argv.includes("--extra") ? 10 : 0;i<end;i+=2) {
  await Promise.all(cases.slice(i,i+2).map(async ([kind,userContent],offset)=>{
    const start=Date.now();
    try {
      const { text }=await requestModelRawText({apiKey,sessionTag:"fixture-"+start+"-"+offset,
        model:kind==="edit"?"deepseek-v4.1-flash":"muse-ember-1.1",
        effort:kind==="deck"?"max":kind==="edit"?"high":"minimal",
        system:kind==="deck"?REPLY_DECK_SI_V1:kind==="edit"?REPLY_REVISION_SI_V1:CHAT_SI_V1,
        userContent,responseFormatJson:kind!=="chat",signal:AbortSignal.timeout(75000)});
      console.log(JSON.stringify({id:i+offset,userContent,ms:Date.now()-start,text}));
    } catch { console.error("Failed fixture",i+offset);process.exitCode=1; }
  }));
}
