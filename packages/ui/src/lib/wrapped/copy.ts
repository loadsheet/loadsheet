// Wrapped's words, as approved in the v5 prototype. {name} is filled from the data; \n is a line break.
// The layout fits up to: HEAD 2 lines x 14 characters, SIDE 80, BODY 110, NOTE 60.
// {n|one|many} picks the word for the count in {n}: "{n} {n|time|times}" reads "1 time" and "3 times".
export const COPY = {
  title: "loadsheet Wrapped — your last {days} days",
  titleOne: "loadsheet Wrapped — one day",
  mark: "loadsheet Wrapped",
  dayCount: "{n} {unit}",
  day: "day",
  days: "days",
  more: "{n} more",
  slides: {
    // head and hint can use {days}, {harnesses}, {from} and {to}
    welcome: {
      head: "How your last\n{days} days went",
      headOne: "How your\nday went",
      hint: "Arrow keys, scroll, or click",
      // the story's one privacy line
      local: "Counted on this machine. Nothing was uploaded.",
      // under the row of harness dots; {n} is how many harnesses have chats in the window
      stat: "{n} {n|harness|harnesses}",
    },
    days: {
      // when Claude Code's history is long enough that its 30-day cleanup is what cut it off
      head: "days still\non disk",
      body: "{from} to {to}. Claude Code deletes chats after 30 days by default.",
      // a shorter history: nothing was deleted yet, so it reads as how far back the chats go
      headNew: "{days|day|days} of chats\nso far",
      bodyNew: "Your oldest chat on this machine is from {from}.",
      bodyOne: "Your chats on this machine are all from {to}.",
      // `--days` cut the history at the window's first day, so older chats may exist
      headFull: "{days|day|days} of chats",
      bodyFull: "{from} to {to}.",
      bodyFullOne: "On {to}.",
    },
    tokens: {
      head: "tokens",
      body: "About {novels} {novels|novel|novels} at 100k tokens each.",
      bodySmall: "Less than a novel at 100k tokens.",
      started: "You started {sessions} {sessions|session|sessions}.",
      startedAgents:
        "You started {sessions} {sessions|session|sessions}, and your agents started {subagents} more on their own.",
    },
    dollars: {
      head: "at public\nAPI prices",
      body: "This is what your tokens would cost at {date} rates, not a bill.",
      partial:
        "Estimate for {priced} of your tokens at {date} rates. The rest have no known price.",
      cache: "{cache} of your input tokens came from the prompt cache.",
    },
    limits: {
      head: "per 1% of your\n{harness} limit",
      // Codex can reset a limit early, so the windows are counted, not calendar weeks
      body: "A full week is {full} at API prices. You hit 100% in {maxed} of {weeks} limit {weeks|window|windows}.",
      bodyNever:
        "A full week is {full} at API prices. You never hit 100% across {weeks} limit {weeks|window|windows}.",
      claude: "Claude Code hit its usage limit {n} {n|time|times}.",
      full: "100%",
    },
    busiest: {
      side: "tokens on {weekday} {date}, your busiest day.",
      // the popover on a hovered or focused day bar
      pop: {
        date: "{weekday} {date}",
        tokens: "tokens",
        sessions: "your sessions",
        subagents: "agent sessions",
        requests: "requests",
      },
    },
    together: {
      side: "agents running on average in a typical day's busiest hour, including subagents.",
      body: "Your busiest hour was {weekday} {date} starting at {time}, averaging {peak} {peak|agent|agents} at once.",
    },
    rhythm: {
      head: "{n|hour|hours} a day\nyour agents ran",
      lines: [
        "{hour} is your peak hour",
        // the weekday, not a date: the busiest-day slide already names one date
        "{share} on {weekday}s, your busiest day of the week",
        "{weekend} on weekends",
        "{night} from midnight to 6:00",
      ],
      total: "{agentTime} of agent work in {days} {days|day|days}, added up across sessions.",
      span: {
        year: "year",
        years: "years",
        month: "month",
        months: "months",
        day: "day",
        days: "days",
        hour: "hour",
        hours: "hours",
      },
      weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      weekdayNames: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
      hour: "{from}:00",
    },
    turns: {
      head: "for the median\nagent turn",
      body: "{turns} turns, from your prompt to the agent's last action. One in ten ran past {p90}.",
      median: "med {v}",
    },
    projects: {
      head: "{n|project|projects}\ntouched",
      body: "Your top project, {top}, used {topShare} of your tokens.",
      bodyOne: "All your tokens went to {top}.",
      bodyNoRepo: "{topShare} of your tokens went to chats outside a repository.",
      bodyOneNoRepo: "All your tokens went to chats outside a repository.",
      // the popover on a hovered or focused cell
      pop: { tokens: "tokens", sessions: "sessions", compactions: "compactions" },
    },
    models: {
      side: "of your tokens went to {model}. {second} came second with {secondShare}.",
      sideOne: "of your tokens went to {model}, the only model you used.",
    },
    tone: {
      head: "of your sessions\nhad you yelling",
      body: "You yelled in {yelled} of {prompts} prompts, including {shouted} in all caps and {swore} with a swear word or insult.",
      bodyShouted: "You yelled in {yelled} of {prompts} prompts, including {shouted} in all caps.",
      bodySwore:
        "You yelled in {yelled} of {prompts} prompts, including {swore} with a swear word or insult.",
      bodyPlain: "You yelled in {yelled} of {prompts} prompts.",
      harness: "You were hardest on {harness}: {yelled} of its {sessions} sessions.",
      harnessOnly: "{harness} heard it in {yelled} of its {sessions} sessions.",
      calm: "{harness} got off easiest, {yelled} of {sessions}.",
      calmNever: "You never yelled at {harness}, not once in {sessions} sessions.",
      same: "Every harness heard you yell about as often.",
      sameNever: "None of these harnesses heard you yell.",
      thanks: "You also said please or thanks in {thanks} {thanks|prompt|prompts}.",
    },
    compactions: {
      head: "{n|time|times} a chat\ncompacted",
      body: "{compacted} of your {sessions} sessions compacted at least once.",
      bodyAll: "Every session you started compacted at least once.",
    },
    quadrant: {
      head: "{n|skill|skills} you\nnever used",
      body: "Out of {installed} in {harness}. Even unused, their descriptions add {tokens} tokens to every chat.",
      favorite: "You used {skill} most, {uses} {uses|time|times}.",
      uses: "↑ uses",
      median: "median {median}",
      perChat: "tokens per chat →",
      never: "never used",
      heavy: "heavy, never used",
      heavyStat: "{n} {n|skill|skills} · {tokens} tokens",
    },
    doctor: {
      side: "tokens you can free up in every {harness} chat.",
      body: "That adds up to {tokens} tokens across all your requests in {days} {days|day|days}.",
      starts: "starts with {n}",
      fixes: "fixes {n}",
      free: "free {n}",
      share: "Share your Wrapped",
      fix: "Copy prompt to fix your setup",
      copied: "Prompt copied. Paste it into {harness}.",
      copyFailed: "Couldn’t copy. Run npx loadsheet in {harness}.",
      // the prompt the fix button copies, in the local dashboard's format
      prompt:
        "Apply these loadsheet fixes to my {harness} setup. Run `npx loadsheet --json` to get the exact edits.",
      saves: " (saves {n} tokens per chat)",
      hide: "Hide {n} unused skills",
      shorten: "Shorten {n} long descriptions",
      hideManual: "Hide {n} manual-only skills from the model",
      fitList: "Fit {n} skills cut from the list",
      keepYear: "Keep chats for a year",
    },
  },
  share: {
    title: "Share your Wrapped",
    canvas: "Your loadsheet Wrapped card",
    close: "Close",
    templatesLabel: "Card",
    itemsLabel: "On the card",
    templates: {
      overview: { name: "Overview", hint: "Tokens, API price, days, and top model" },
      setup: { name: "Setup", hint: "Unused skills and tokens back per chat" },
      rhythm: { name: "Rhythm", hint: "Heat map, hours a day, and agent time" },
    },
    items: {
      days: "Days",
      usd: "API price",
      model: "Top model",
      back: "Tokens back per chat",
      favorite: "Favorite skill",
      hours: "Hours a day",
      agentTime: "Agent time",
    },
    note: "The image is made on your machine. Nothing is uploaded.",
    copy: "Copy image",
    download: "Download",
    xLabel: "Post on X",
    blueskyLabel: "Post on Bluesky",
    linkedinLabel: "Post on LinkedIn",
    copied: "Image copied. Paste it into your post.",
    attach: "Image downloaded. Attach it to your post.",
    copyFailed: "Couldn’t copy, so it downloaded instead",
    downloaded: "Image downloaded",
    post: "My coding agents, wrapped. It runs locally and nothing is uploaded. See yours: {cmd}",
    card: {
      brand: "loadsheet",
      brand2: "wrapped",
      tokens: "tokens",
      inDays: "in {days} {days|day|days}",
      usd: "at API prices",
      modelShare: "{share} of tokens",
      unused: "{n|skill|skills} never used",
      unused2: "in {harness}",
      back: "tokens back in every",
      back2: "{harness} chat",
      favorite: "Favorite skill",
      favoriteUses: "{uses} {uses|use|uses}",
      hours: "{n|hour|hours} a day",
      hours2: "your agents ran",
      agentTime: "of agent work, added up",
      weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    },
  },
};

export type WrappedCopy = typeof COPY;

/** Fills `{name}` slots from `v`; a slot with no value stays as written. */
export const fill = (tpl: unknown, v: Record<string, unknown> = {}): string =>
  String(tpl)
    .replace(/\{(\w+)\|([^|{}]*)\|([^|{}]*)\}/g, (m, k: string, one: string, many: string) =>
      k in v ? (Number(String(v[k]).replace(/,/g, "")) === 1 ? one : many) : m,
    )
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

/** COPY with `override`'s strings in place of its own, as the layout checks swap in the longest the slots allow. */
export const mergeCopy = (override: unknown): WrappedCopy => {
  const out = structuredClone(COPY) as any;
  const merge = (a: any, b: any) => {
    for (const k in b) {
      if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]))
        merge((a[k] = a[k] || {}), b[k]);
      else a[k] = b[k];
    }
  };
  if (override && typeof override === "object") merge(out, override);
  return out;
};
