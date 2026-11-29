import { describe, expect, it } from "vite-plus/test";
import { lengthsPassed, promptTone } from "../src/index.ts";

const yelled = (text: string) => promptTone(text).yelled;

describe("promptTone", () => {
  it("hears a yell in capitals, a swear, an insult or a fed-up word, in English and Spanish", () => {
    for (const text of [
      "WHY IS THIS STILL BROKEN",
      "wtf is this",
      "this is bullshit",
      "you are so useless",
      "bro, it's the same error",
      "seriously, the same bug",
      "come on, read the file",
      "how many times do I have to say it",
      "I already told you to stop",
      "again??",
      "it still fails!!!",
      "joder, otra vez lo mismo",
      "¿en serio? sigue roto",
      "otra vez?!",
      "te lo he dicho mil veces",
      "eres un inútil",
      "qué mierda es esto",
    ]) {
      expect(yelled(text), text).toBe(true);
    }
  });

  it("hears none in a calm prompt, in code, paths, tags, quotes or constants", () => {
    for (const text of [
      "Fix the failing test in the parser",
      "Add a README section about the CLI",
      "run `git commit -m 'fix shit'` and push",
      "```\nconsole.log('WTF')\n```\nwhy does this print?",
      "look at ~/work/fuck-it/index.ts",
      "<system-reminder>STOP DOING THAT RIGHT NOW</system-reminder> fix the test",
      "> you are useless\nthat's what the bot said, fix its prompt",
      "Set HEAVY_WAIT and CACHE_LAYOUT in the README",
      "the garbage collection is slow",
      "make the dumb component smaller",
      "Is the API ready? Ship it",
    ]) {
      expect(yelled(text), text).toBe(false);
    }
  });

  it("tells capitals and swears apart, and hears please or thanks on its own", () => {
    expect(promptTone("FIX THE BUILD NOW PLEASE")).toEqual({
      yelled: true,
      shouted: true,
      swore: false,
      thanked: true,
    });
    expect(promptTone("damn, it broke")).toEqual({
      yelled: true,
      shouted: false,
      swore: true,
      thanked: false,
    });
    expect(promptTone("gracias, ahora haz el commit")).toEqual({
      yelled: false,
      shouted: false,
      swore: false,
      thanked: true,
    });
  });
});

describe("lengthsPassed", () => {
  it("names the length edges a turn passed, from its last length to its new one", () => {
    expect(lengthsPassed(undefined, 0)).toEqual([0]);
    expect(lengthsPassed(undefined, 45_000)).toEqual([0, 1]);
    expect(lengthsPassed(45_000, 125_000)).toEqual([2, 3]);
    expect(lengthsPassed(125_000, 130_000)).toEqual([]);
    expect(lengthsPassed(undefined, 3 * 3600_000)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
