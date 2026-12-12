@AGENTS.md

## Prompt history

The job application this project belongs to asks for prompt history.

- `PROMPTS.md` is written by the hook in `.claude/hooks/log-prompt.mjs`. Do not edit it unless the user asks to trim it, and never reword an entry. Commit it together with the work it led to.
- End the message of every commit you helped write with these two trailers, as the last lines, with no blank line between them:

  ```
  Prompt: M6
  Co-Authored-By: Claude <model name> <noreply@anthropic.com>
  ```

  Replace `M6` with the milestone the work belongs to, from `M0` (project setup) to `M8`. Ask if it is not clear. The `Co-Authored-By` line is what marks a commit as AI-assisted, so do not leave it out.
- Exception: chores (subject starting `chore:` or `chore(scope):`) take neither trailer.
