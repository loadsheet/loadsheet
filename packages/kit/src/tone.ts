// How a prompt reads, in four flags. The text is read once, where the prompt is parsed, and never kept.

/** What a prompt's tone says; `yelled` is true whenever `shouted` or `swore` is, or the prompt is plainly fed up. */
export interface PromptTone {
  readonly yelled: boolean;
  readonly shouted: boolean;
  readonly swore: boolean;
  readonly thanked: boolean;
}

// Swear words and insults in English and Spanish. Each one is an obvious sign the user is angry;
// words with a technical sense ("dumb component", "garbage collection", "useless re-render") count
// only aimed at the agent.
const SWEAR = new RegExp(
  [
    String.raw`\b(?:fuck\w*|f+u+c+k+\w*|fck\w*|fk|wtf+|wth|stfu|ffs|omfg|fml)\b`,
    String.raw`\b(?:shit\w*|bullshit|crap(?:py)?|damn(?:it)?|goddamn\w*|dammit)\b`,
    String.raw`\b(?:stupid|idiot\w*|moron\w*|dumbass|asshole|bitch\w*|pissed|jesus christ)\b`,
    String.raw`\byou(?:'re| are|r)? (?:so |such an? |fucking |really |completely |totally )?(?:useless|dumb|stupid|an idiot|an? moron|incompetent|garbage|trash|pathetic|worthless|retarded)\b`,
    String.raw`\b(?:this|that|it)(?:'s| is) (?:so |fucking |total |complete |absolute )?(?:garbage|trash|bullshit|pathetic)\b`,
    String.raw`\b(?:mierda\w*|joder|j[oó]dete|jodid[oa]s?|jodas|coño|put[oa]s?|hostias?|cabr[oó]n\w*|gilipollas|idiotas?|imb[ée]cil\w*|est[úu]pid[oa]s?|in[úu]til\w*|pendej[oa]s?|carajo|cojones|capull[oa]s?|subnormal\w*|pelotud[oa]s?|me cago)\b`,
  ].join("|"),
  "iu",
);

// Words that say the user is fed up, without a swear: "bro", "seriously", "come on", "otra vez?!".
const FED_UP = new RegExp(
  [
    String.raw`\b(?:bro|bruh|dude|ugh+|argh+|seriously|smh)\b`,
    String.raw`\b(?:come on|are you (?:kidding|serious|joking)|what the (?:hell|heck)|why the (?:hell|heck)|for (?:god'?s|christ'?s|heaven'?s|fuck'?s) sake|how many times (?:do|have|must|should) i|i (?:already )?told you)\b`,
    String.raw`\b(?:again|for real)\s*[?!]{2,}`,
    String.raw`(?:\bt[íi]o\b|\bboludo\b|¿\s*en serio|\ben serio\s*[?!]|\botra vez\s*[?!]|\bte lo (?:he )?dicho\b|\bte lo dije\b|\bcu[áa]ntas veces\b|\bpor dios\b|\bmadre m[íi]a\b|\bvenga ya\b|\bla concha\b)`,
    // Runs of punctuation: "!!!", "???", "?!".
    String.raw`[!?]{3,}|\?!|!\?`,
  ].join("|"),
  "iu",
);

const THANKS = /\b(?:thanks|thank you|thx|please|pls|plz|gracias|por favor|porfa)\b/iu;

/** Characters of a prompt read for its tone; what follows them is pasted, not the user's voice. */
const READ = 4000;

// What is not the user's own voice: code, quotes and pasted or tagged blocks, then any word that
// is a link, a path or an identifier such as HEAVY_WAIT, v2 or SHA256.
const NOT_VOICE = [
  /```[\s\S]*?(?:```|$)/gu,
  /`[^`\n]*`/gu,
  /<([A-Za-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gu,
  /<[^>\n]*>/gu,
  /^>.*$/gmu,
];
const NOT_A_WORD = /^(?:https?:\/\/|~?\/|\.{1,2}\/)|[_\d]/u;

const voice = (text: string): string => {
  let rest = text.slice(0, READ);
  for (const pattern of NOT_VOICE) rest = rest.replace(pattern, " ");
  return rest
    .split(/\s+/u)
    .filter((word) => word && !NOT_A_WORD.test(word))
    .join(" ");
};

/**
 * Whether a prompt shouts: at least 12 letters, 80% of them capitals; or a run of three or more
 * words in capitals with 12 letters or more between them, such as "WHY IS THIS STILL BROKEN".
 */
const shouts = (text: string): boolean => {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length >= 12) {
    const upper = letters.filter((letter) => letter !== letter.toLowerCase()).length;
    if (upper / letters.length >= 0.8) return true;
  }
  for (const run of text.match(/(?:(?<!\p{L})\p{Lu}{2,}(?!\p{L})[\s,.!?']*){3,}/gu) ?? []) {
    if ((run.match(/\p{L}/gu) ?? []).length >= 12) return true;
  }
  return false;
};

/** How a prompt the user wrote reads: whether they yelled, shouted in capitals, swore, or said please or thanks. */
export const promptTone = (text: string): PromptTone => {
  const own = voice(text);
  const shouted = shouts(own);
  const swore = SWEAR.test(own);
  return {
    yelled: shouted || swore || FED_UP.test(own),
    shouted,
    swore,
    thanked: THANKS.test(own),
  };
};
