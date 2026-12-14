export const title = "One remediation run under step replay";

const stages = {
  decide: "Deciding on approval",
  await: "Waiting for a human",
  apply: "Applying the fix",
  perform: "Rolling back the config",
  observe: "Watching the checkout API",
  verify: "Judging the fix",
};

const seen = { heals: "the checkout API heals", persists: "the checkout API keeps failing", silent: "the checkout API logs nothing", unavailable: "the checkout API did not answer" };

const stage = (v) => {
  if (v.pc === "await") return v.event === "none" ? "Waiting for a human, no answer yet" : "Waiting for a human, answer sent";
  if (v.pc === "verify") return `Judging the fix after ${seen[v.observation]}`;
  return v.pc === "done" ? "Run finished" : stages[v.pc];
};

export const state = (v) => `${stage(v)}, ${v.health}`;

const labels = {
  DecideApproval: "the policy decides",
  HumanAnswers: "a human answers",
  ReceiveAnswer: "the run receives the answer",
  ApprovalTimesOut: "the approval times out",
  FlipKillSwitch: "someone flips the kill switch",
  ApplyRemediation: "apply-remediation runs",
  PerformRollback: "emit-post-action runs",
  ObserveHealing: "observe-healing runs",
  VerifyHealing: "verify-healing runs",
  ResetThenNewerBreak: "a reset and a newer break replace the incident",
};

export const step = (action, from, to) => {
  const label = labels[action];
  if (label === undefined) return null;
  return to.replays > from.replays ? `${label} [its result is lost, so it replays]` : label;
};
