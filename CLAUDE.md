@AGENTS.md

## Prompt history

The job application this project belongs to asks for prompt history.

- `PROMPTS.md` is written by the hook in `.claude/hooks/log-prompt.mjs`. Do not edit it unless the user asks to trim it, and never reword an entry. Commit it together with the work it led to.
- Every commit except a `chore:` needs the trailers `Prompt: M<n>` and `Co-Authored-By`; `.githooks/commit-msg` checks the format. `M<n>` is the milestone the work belongs to, from `M0` (project setup) to `M9`. Ask if it is not clear.
