import { firstTurnContext } from "./first-turn-context.ts";
import type { NamedQuery } from "./query.ts";
import { skillWeight } from "./skill-weight.ts";
import { spendShare } from "./spend-share.ts";

/** The named queries `loadsheet usage query <id>` runs. Adding one is a file in this folder and a line here. */
export const queries: readonly NamedQuery[] = [spendShare, skillWeight, firstTurnContext];

export const findQuery = (id: string): NamedQuery | undefined =>
  queries.find((query) => query.id === id);
