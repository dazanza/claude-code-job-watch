export type Job = { pid: number; ran: number; cwd: string; prompt: string; quiet: number; sessionId: string; session: string }
export type Shell = { id: string; label: string; command: string; startedAt: number; ended?: string }
export type Helper = { id: string; label: string; type: string; model: string; sessionId: string; session: string; done: boolean; quiet: number }
// a non-Claude worker running now: Codex, Gemini (agy), MLX tools, apfel-try
export type Worker = { pid: number; tool: string; ran: number; command: string; sessionId: string; session: string }
// a recent hand-off from the delegation log; status ok | fail | interrupted | bg | '' (older rows); secs -1 = unknown
// session: its name; live: whether that session is still open
export type Handoff = { tool: string; status: string; secs: number; command: string; age: number; sessionId: string; session: string; live: boolean }
// an open Claude session on this Mac; status as it reports it: busy | shell | idle | …; since: seconds in that status (-1 unknown)
// state: the job list's own (working | done | blocked | failed | ''); needs: what a blocked or waiting session asks of you
// app: 'desktop app' for a session opened from the Claude desktop app, else ''
export type Session = { id: string; name: string; status: string; since: number; state: string; needs: string; app?: string }
export type Me = { id: string; name: string }
export type Watch = { me: Me; sessions: Session[]; jobs: Job[]; helpers: Helper[]; workers: Worker[]; handoffs: Handoff[]; scannedAt: number; scanError?: string }

declare module 'claude-code' {
  interface PluginState {
    'job-watch': {
      watch: Shaped<Watch>
      shells: Shaped<Shell[]>
      alerted: Shaped<string[]>
    }
  }
}
