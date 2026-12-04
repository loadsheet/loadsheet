// What the message readers share: who wrote a line, and the message it becomes. It handles a
// message's text, so only the readers `messages.ts` gathers import it.
import type { Message, MessageBy, MessageLine } from "@loadsheet/kit/messages";

/** Who wrote a line, and the text that goes with it; a harness's line has none. */
export type Authored = readonly [by: Exclude<MessageBy, { by: "harness" }>, text: string];
export type Written = Authored | Extract<MessageBy, { by: "harness" }>;

/** The line a reader hands the walk for `written`, said at `at` under the id `id`. */
export const messageLine = (
  where: Omit<MessageLine, "message" | "reply">,
  id: string,
  at: number,
  written: Written,
): MessageLine => {
  const message: Message =
    "by" in written ? { ...written, id, at } : { ...written[0], id, at, text: written[1] };
  return { ...where, message };
};
