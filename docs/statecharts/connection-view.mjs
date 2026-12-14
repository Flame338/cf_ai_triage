export const title = "The console's live connection";

export const state = (v) => {
  if (v.phase === "loading") return "Loading the sandbox state";
  if (v.connection === "open") return "Live";
  if (v.connection === "closed") return "Offline, retry scheduled";
  return "Connecting";
};

const labels = {
  StateLoads: "the first state load settles",
  SocketOpens: "the socket opens",
  SocketCloses: "the socket closes",
  TimerFires: "the backoff timer fires",
  Recover: "the browser comes online or the tab becomes visible",
};

export const step = (action) => labels[action] ?? null;
