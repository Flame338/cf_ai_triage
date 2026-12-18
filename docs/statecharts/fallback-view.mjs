export const title = "A run whose fast-path fix fails";

const labels = {
  fast_apply: "Applying the known error's fix",
  fast_verify: "Verifying the known error's fix",
  plan: "Fast path failed: entry demoted",
  compensate: "Undoing the failed fix",
  slow_diagnose: "LuxCore search and Llama diagnosis",
  slow_apply: "Applying the diagnosed fix",
  slow_verify: "Verifying the diagnosed fix",
  healed: "Healed",
  escalated: "Escalated to a human",
};

export const state = (v) => labels[v.phase];

const groups = { fast_apply: "fast", fast_verify: "fast", plan: "fallback", compensate: "fallback", slow_diagnose: "slow", slow_apply: "slow", slow_verify: "slow", healed: "end", escalated: "end" };

export const group = (v) => groups[v.phase];

export const colors = { fast: "teal", fallback: "orange", slow: "blue", end: "tan" };

export const step = (action, from) => {
  switch (action) {
    case "FastPathApplies":
      return "the policy allows the known error's fix";
    case "FastPathVerified":
      return "no errors after the fix";
    case "FastPathFails":
      return "errors continue after the fix";
    case "FallBack":
      return from.reversible ? "the budget has room [the fix can be undone]" : "the budget has room [the fix cannot be undone]";
    case "BudgetSpent":
      return "the disruption budget is spent";
    case "Compensate":
      return "the target undoes the fix";
    case "SlowPathProposes":
      return "Llama proposes a fix";
    case "SlowPathNeedsHuman":
      return "Workers AI or its budget gives no answer";
    case "SlowPathApplies":
      return "the policy allows the diagnosed fix";
    case "SlowPathVerified":
      return "no errors after the fix";
    case "SlowPathFails":
      return "errors continue after the fix";
    case "ReplayApply":
      return "the engine replays the apply step after a crash";
    case "Done":
      return null;
  }
  return null;
};
