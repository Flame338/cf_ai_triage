export const title = "A known error's lifecycle in the KEDB";

const status = { absent: "Not in the KEDB", active: "Active: proposed on a fingerprint match", demoted: "Demoted: never proposed again" };

export const state = (v) => `${status[v.entry]}${v.postmortem ? ", postmortem written" : ""}`;

export const group = (v) => v.entry;

export const colors = { absent: "tan", active: "teal", demoted: "orange" };

export const step = (action, from) => {
  switch (action) {
    case "SlowPathVerified":
      return from.entry === "absent" ? "a diagnosed fix is verified" : "a diagnosed fix with the same action and fingerprint is verified";
    case "FastPathVerified":
      return "the entry's own fix is verified again";
    case "FastPathFailed":
      return "the entry's fix fails verification";
    case "ForgetPostmortem":
      return "someone deletes the postmortem";
    case "ForgetKnownErrors":
      return "someone clears the KEDB";
  }
  return null;
};
