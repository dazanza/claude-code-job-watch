# Changelog

What changed in each version of job-watch.

To update, run these two commands in a terminal, then start a new session:

```
claude plugin marketplace update claude-code-job-watch
claude plugin update job-watch@claude-code-job-watch
```

## 0.1.16 (2026-12-09)

- A card that needs you now says what it needs, not the commands to type. Shell lines and bracketed asides are left out, and separate asks are shown apart.

## 0.1.15 (2026-12-09)

- A background `claude -p` run now shows the words of its prompt, not its command-line flags. Before, a run started with `--settings <file>` showed the settings path.
- A background run whose prompt is sent on standard input is now counted too. Its row names the folder it runs in.
- The README picture shows the new desktop look.

## 0.1.14 (2026-12-09)

- In the desktop app, each card has a soft fill for its status: yellow when it needs you, green when it is working, red when it failed. Idle and finished sessions stay plain.
- The status shows under the session name as a coloured dot and a word, so a long name never pushes it off the card.
- The whole panel sits on a light grey background.

## 0.1.11 (2026-12-09)

- The desktop, VS Code and phone apps get their own layout. Colours stay readable on a light page, the waiting question is shown in plain text, and idle sessions line up in columns. The terminal look does not change.
- The README explains how to install the panel in the desktop app, and shows the panel in the terminal and in the desktop app side by side.

## 0.1.10 (2026-12-08)

- A Codex or Gemini hand-off that fails with a usage error is now marked as failed, even when its output went through a pipe such as `| tail`.

## 0.1.9 (2026-12-08)

- First public release. One card per open Claude Code session shows:
  - what the session is doing
  - its helper agents and the model each one runs on
  - its hand-offs to Codex, Gemini and local models from the last 30 minutes, and whether each one worked
  - whether the session is waiting for your answer
