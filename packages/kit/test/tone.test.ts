import { describe, expect, it } from "vite-plus/test";
import { byAgent, lengthsPassed, promptTone, viaT3 } from "../src/index.ts";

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
      "store the project id as a FK",
      "las búsquedas dan resultados inútiles",
      "he hablado con el tío de soporte",
      "I don't care about the scope seriously, run more agents",
      'the reviewer said "this looks stupid" about the marks',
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

describe("byAgent", () => {
  it("tells a brief an agent wrote to a delegated one from a prompt the user wrote", () => {
    for (const text of [
      "Act as the reviewer for this task. Read the diff",
      "[T3 Code: the agent in another thread sent this]",
      "Delegated task (from the parent thread): fix the build",
      "You generate concise thread titles",
    ]) {
      expect(byAgent(text, true), text).toBe(true);
    }
    for (const text of ["fix the build", "act as the reviewer and read the diff"]) {
      expect(byAgent(text, true), text).toBe(false);
    }
  });

  it("reads a role or a title request as the user's own outside a session T3 Code drove", () => {
    expect(byAgent("Act as the reviewer for this task. Please review the diff.", false)).toBe(
      false,
    );
    expect(byAgent("You generate concise commit messages from now on", false)).toBe(false);
    expect(byAgent("Delegated task (from the parent thread): fix the build", false)).toBe(true);
    expect(viaT3("t3-code")).toBe(true);
    expect(viaT3("T3 Code")).toBe(true);
    expect(viaT3("cli")).toBe(false);
    expect(viaT3(undefined)).toBe(false);
  });
});
