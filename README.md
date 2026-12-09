# job-watch

A Claude Code mod that adds a side panel for every Claude Code session open on your machine. For each session, the panel shows:

- what the session is doing now
- which helper agents and outside tools it handed work to (Codex, Gemini, local models)
- whether each hand-off worked
- whether the session is waiting for your answer

<img src="docs/panel.png" width="620" alt="The job-watch panel in the terminal and in the Claude desktop app, with the same five demo sessions: one working with hand-offs to Codex, Gemini and an MLX skill, one waiting for an answer, one running Codex and Gemini, one done, and one idle">

I built it because I run several sessions at once and hand work to other tools. I could not tell if a hand-off to Codex or Gemini worked, failed or was still running.

## Install

1. In Claude Code, run:

   ```
   /plugin install job-watch --marketplace dazanza/claude-code-job-watch
   ```

2. Start a new session. The panel opens by itself.

In the Claude desktop app, `/plugin` does not run. Click **+** next to the prompt box, then **Plugins**, then **Add marketplace**, and enter `dazanza/claude-code-job-watch`. Then click **Add plugin**. The panel works in the desktop app's Code tab too, with its own layout.

To open the panel again, type `/jobs`.

What changed in each version, and how to update: [CHANGELOG.md](CHANGELOG.md).

## Session cards

The panel shows one card per open session. Your current session comes first, under **THIS SESSION**. Each card shows the session name, then its status on the next line.

The border colour shows the session status:

| Colour | Status |
|---|---|
| Yellow | Needs you. The session waits for an answer or a permission prompt. The question shows under the status. |
| Red | Failed. |
| Green | Working. Claude is busy, or a helper agent or command still runs. |
| Grey | Idle, done or closed. |

Sessions that are idle or done, with nothing running, show as one line each under **IDLE OR DONE**.

## Rows inside a card

| Row | Meaning |
|---|---|
| `● coder sonnet 5.5` | A helper agent that still runs, with the model that answered. "stuck?" shows after 20 minutes with no activity. |
| `● Codex running 3m` | An outside tool that still runs for this session. |
| `✓ Codex · 42s · 2m ago` | A hand-off from the last 30 minutes that worked, how long it took, and when. |
| `✗` | The hand-off failed. |
| `▶` | The hand-off still runs in the background. |
| `?` | The result of the hand-off is not known. |

The status line under the prompt counts the running work and the sessions that need you. A notification shows when a run or helper agent has had no activity for 20 minutes.

## Recognised hand-offs

The panel records a hand-off when Claude runs one of these programs with the Bash tool:

- `codex`
- `agy` (Gemini)
- `mlx-skill` and `mlx-agent`
- `apfel-try`
- a request to a local MLX server on `localhost:8321`
- `ollama run qwen`

To add a program, edit `PROGRAMS` in `hooks/register.tsx` and `WORKERS` in `scan.py`.

A hand-off counts as failed when the command exits with an error. It also counts as failed when the last 5 lines of output hold the tool's own error message. This catches a pipe such as `codex exec … | tail`, which hides the exit code of `codex`.

The panel writes hand-offs to `handoffs.jsonl` in the mod's data folder. This file stays on your machine.

## Requirements

- Claude Code with mod support (plugin hooks)
- `python3` at `/usr/bin/python3`
- macOS. Linux is not tested.

## Develop

Run the test:

```
claude plugin test .
```

Check the plugin files:

```
claude plugin validate .
```

## Licence

MIT
