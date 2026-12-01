import { costPerMergedPull } from "./cost-per-merged-pull.ts";
import { firstTurnContext } from "./first-turn-context.ts";
import { memoryWeight } from "./memory-weight.ts";
import type { NamedQuery } from "./query.ts";
import { skillWeight } from "./skill-weight.ts";
import { spendAfterPull } from "./spend-after-pull.ts";
import { spendShare } from "./spend-share.ts";
import { subagentCost } from "./subagent-cost.ts";
import { wakes } from "./wakes.ts";

/** The named queries `loadsheet usage query <id>` runs. Adding one is a file in this folder and a line here. */
export const queries: readonly NamedQuery[] = [
  spendShare,
  skillWeight,
  firstTurnContext,
  subagentCost,
  wakes,
  spendAfterPull,
  costPerMergedPull,
  memoryWeight,
];

export const findQuery = (id: string): NamedQuery | undefined =>
  queries.find((query) => query.id === id);
