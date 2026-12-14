export const title = "Break, reset and settle on the checkout API";

const finished = (v) => Object.values(v.pc).every((label) => label === "done");

export const state = (v) => `${v.health === "DEGRADED" ? "Incident open" : "No incident"}, ${v.config === "broken" ? "app broken" : "app healthy"}${finished(v) ? ", every break and reset finished" : ""}`;

export const group = (v) => ((v.health === "DEGRADED") === (v.config === "broken") ? "consistent" : "out of step");

export const colors = { consistent: "teal", "out of step": "orange" };

const labels = {
  OpenIncident: "a break opens an incident",
  DeployBroken: "a break deploys the bad config",
  TargetFails: "the checkout API call fails",
  SettleBreak: "a break settles",
  Restore: "a break restores the good config",
  SettleUnavailable: "a failed break resolves its incident",
  ClearIncidents: "the reset resolves the incident",
  ResetRestore: "the reset restores the good config",
  ReserveFence: "the reset takes a fence",
  OvertakenReset: "a newer break overtakes the reset",
};

export const step = (action) => labels[action] ?? null;
