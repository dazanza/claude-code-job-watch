import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Handoff, Helper, Job, Shell, Watch, Worker } from '../types'

const PANE = 'job-watch'
const TITLE = 'Running work'
const EVERY_MS = 30_000
const QUIET = 10 * 60 // seconds without activity before a row turns yellow
const STALL = 20 * 60 // ... and red

const EMPTY: Watch = { me: { id: '', name: '' }, sessions: [], jobs: [], helpers: [], workers: [], handoffs: [], scannedAt: 0 }
const watch = atom({ plugin: 'job-watch', key: 'watch' } as const, EMPTY, { shape: 'watch-5' })

// hand-off log names -> what the panel calls them
const TOOL: Record<string, string> = {
  codex: 'Codex', gemini: 'Gemini (agy)', 'mlx-skill': 'MLX skill', 'mlx-agent': 'MLX agent',
  apfel: 'apfel', 'qwen-mlx': 'MLX server', 'qwen-ollama': 'Ollama',
}
const toolName = (t: string) => TOOL[t] ?? t
// hand-off result -> mark, colour and the word after the tool's name; '' is an older log row written before results were recorded
const RESULT: Record<string, [string, string, string]> = {
  ok: ['✓', 'green', ''], fail: ['✗', 'red', ' · failed'], interrupted: ['✗', 'red', ' · stopped'],
  running: ['▶', 'cyan', ' · running'], bg: ['?', 'gray', ' · result unknown'],
}
// the hand-off log's command preview: first 80 characters, commas as ';', one line
const preview = (command: string) => command.slice(0, 80).replace(/,/g, ';').replace(/\n/g, ' ').trim()
// a background shell's end status -> hand-off result
const ENDED: Record<string, string> = { completed: 'ok', failed: 'fail', killed: 'interrupted', stopped: 'interrupted' }

// ── Hand-off logging: every Bash call that hands work to a non-Claude worker gets one line in
// <plugin data>/handoffs.jsonl, which scan.py reads back for the panel.
// The program must sit where a command starts (line start, after ; & | ( or $( ), optionally behind
// timeout/nohup or a path, so `grep codex notes.md` is not a hand-off.
const atCmd = (name: string) =>
  new RegExp(String.raw`(^|[;&|(]|\$\()\s*((g?timeout)\s+\S+\s+|nohup\s+)?([^\s;&|()]*/)?${name}(\s|$)`, 'm')
const PROGRAMS: [RegExp, string][] = [
  [atCmd('codex'), 'codex'], [atCmd('agy'), 'gemini'], [atCmd('mlx-skill'), 'mlx-skill'],
  [atCmd('mlx-agent'), 'mlx-agent'], [atCmd('apfel-try'), 'apfel'],
  [/mlx-vault|localhost:8321/, 'qwen-mlx'], [/ollama run qwen/, 'qwen-ollama'],
]
export function delegateOf(command: string): string {
  // `codex --help`, `agy --version` and the like are not hand-offs
  if (/\s--?(help|version|h|V)(\s|$)/.test(command) && !/\s(exec|-p|--print)\s/.test(command)) return ''
  return PROGRAMS.find(([re]) => re.test(command))?.[1] ?? ''
}
// A clean exit is not proof: a pipe like `codex exec … | tail` hides the tool's own exit code, so the
// tool's own error lines in the last 5 lines of output also count as a failure ("For more information, try '--help'."
// is the closing line of a usage error, which survives a `| tail` that cut the error line itself).
export function statusOf(ran: any, tool: string, command: string): string {
  if (ran?.isError) return 'fail'
  const r = ran?.result ?? {}
  if (r.backgroundTaskId) return 'bg'
  if (r.interrupted) return 'interrupted'
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const tail = out.split('\n').filter(l => /\S/.test(l)).slice(-5)
  if (tail.some(l => /^(ERROR|Error|error):|^curl: \(\d+\)|hit your usage limit|: command not found$|^For more information, try '--help'\.$/.test(l))) return 'fail'
  if (tool === 'qwen-mlx' && !out.trim() && !/>|-o /.test(command)) return 'fail' // the server gave no reply
  return 'ok'
}
async function logHandoff($: EngineInterface, row: Record<string, unknown>) {
  const env = await $.process.hookEnv()
  const file = `${env.CLAUDE_PLUGIN_DATA}/handoffs.jsonl`
  // one appended line per hand-off; several sessions may write at once, and >> keeps their lines whole
  await $.process.run(['/bin/sh', '-c', 'printf "%s\\n" "$1" >> "$2"', 'sh', JSON.stringify(row), file])
}
const shells = atom({ plugin: 'job-watch', key: 'shells' } as const, [] as Shell[], { shape: 'shells-1' })
const alerted = atom({ plugin: 'job-watch', key: 'alerted' } as const, [] as string[], { shape: 'alerted-1' })

const norm = (s: string) => s.replace(/["']/g, '').replace(/\s+/g, ' ').trim()
const promptOf = (command: string) => norm(command).match(/claude (?:-p|--print) (.*)/)?.[1] ?? ''
const mins = (s: number) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`)
const level = (quiet: number) => (quiet >= STALL ? 'red' : quiet >= QUIET ? 'yellow' : 'green')

// A shell this session opened for a claude -p run: its run still alive, gone (hung), or not a claude run at all
function shellState(s: Shell, jobs: Job[], now: number): 'covered' | 'hung' | 'open' {
  const p = promptOf(s.command).slice(0, 60)
  if (!p) return 'open'
  if (jobs.some(j => norm(j.prompt).startsWith(p))) return 'covered'
  return now - s.startedAt > 60_000 ? 'hung' : 'covered'
}

async function scan($: EngineInterface) {
  const now = Date.now()
  let w: Watch = { ...EMPTY, scannedAt: now }
  try {
    const { CLAUDE_PLUGIN_DATA: data = '' } = await $.process.hookEnv()
    const out = await $.process.run(['/usr/bin/python3', '-I', `${$.plugin.root}/scan.py`, data])
    if (out.exitCode === 0) {
      const d = JSON.parse(out.stdout)
      w = { me: d.me, sessions: d.sessions ?? [], jobs: d.jobs, helpers: d.agents, workers: d.workers ?? [], handoffs: d.handoffs ?? [], scannedAt: now }
    } else w.scanError = out.stderr.slice(0, 120)
  } catch (err) {
    w.scanError = String(err).slice(0, 120)
  }
  await update($, watch, () => w)

  const working = w.helpers.filter(a => !a.done)
  const open = (await read($, shells)).filter(s => !s.ended)
  const hung = open.filter(s => shellState(s, w.jobs, now) === 'hung')
  const red = [
    ...w.jobs.filter(j => level(j.quiet) === 'red').map(j => `job:${j.pid}`),
    ...working.filter(a => level(a.quiet) === 'red').map(a => `agent:${a.id}`),
    ...hung.map(s => `hung:${s.id}`),
  ]
  const before = await read($, alerted)
  const fresh = red.filter(k => !before.includes(k))
  if (fresh.length) {
    const text = `${fresh.length} running job${fresh.length > 1 ? 's' : ''} may be stuck: see the ${TITLE} panel`
    $.ui.toast(text)
    $.ui.notify(text, { title: 'Job watch' }).catch(() => {})
    await update($, alerted, a => [...a, ...fresh].slice(-200))
  }
  const mine = [...w.jobs, ...working, ...w.workers].filter(x => x.sessionId === w.me.id).length
  const elsewhere = w.jobs.length + working.length + w.workers.length - mine
  const needYou = w.sessions.filter(s => s.state === 'blocked' || s.status === 'waiting').length
  const parts = [
    mine + elsewhere ? `jobs: ${mine} here, ${elsewhere} elsewhere` : '',
    red.length ? `${red.length} need a look` : '',
    needYou ? `${needYou} session${needYou > 1 ? 's' : ''} need${needYou > 1 ? '' : 's'} you` : '',
  ].filter(Boolean)
  $.ui.status(parts.length ? parts.join(' · ') : undefined)
}

// after a Bash call: log a hand-off and remember a background shell
async function track($: EngineInterface, e: { command: string; description?: string }, ran: any, started: number) {
  const tool = delegateOf(e.command)
  if (tool) {
    const status = statusOf(ran, tool, e.command)
    const { transcriptPath } = await $.session.info()
    const sessionId = transcriptPath.split('/').pop()?.replace(/\.jsonl$/, '') ?? ''
    // secs includes any permission prompt before the run; good enough for "how long did it take"
    await logHandoff($, { ts: Math.round(started / 1000), tool, status, secs: Math.round((Date.now() - started) / 1000), command: preview(e.command), sessionId })
  }
  const id = (ran as any).result?.backgroundTaskId as string | undefined
  if (id) {
    const shell: Shell = { id, label: e.description || e.command.slice(0, 60), command: e.command, startedAt: Date.now() }
    await update($, shells, list => [...list.filter(s => s.id !== id), shell].slice(-50))
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'jobs', description: 'Show every open session, its helper agents and its hand-offs in a side panel' })
    void $.ui.open({ id: PANE, title: TITLE })
    void scan($)
    $.clock.every(EVERY_MS, () => void scan($))
    return next(e)
  })

  on('command.run', { command: 'jobs' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await scan($)
    return { text: `${TITLE} panel opened.` }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const started = Date.now()
    const ran = await next(e)
    // the panel's bookkeeping must never fail the user's command
    await track($, e, ran, started).catch(() => {})
    return ran
  })


  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const ran = await next(e)
    const id = e.task_id ?? e.shell_id
    if (id) await update($, shells, list => list.map(s => (s.id === id ? { ...s, ended: 'stopped' } : s))).catch(() => {})
    return ran
  })

  // a background task's completion notice names its id and status
  on('session.append', async ($, e, next) => {
    const raw = JSON.stringify(e.message)
    const id = raw.match(/<task-id>([^<]+)<\/task-id>/)?.[1]
    if (id) {
      const code = raw.match(/exit code (\d+)/)?.[1]
      const status = code && code !== '0' ? 'failed' : (raw.match(/<status>([^<]+)<\/status>/)?.[1] ?? 'finished')
      await update($, shells, list => list.map(s => (s.id === id ? { ...s, ended: status } : s))).catch(() => {})
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const w = await read($, watch)
    const list = await read($, shells)
    const now = Date.now()
    // The desktop, VS Code and phone apps draw on a light or dark page in a proportional font: raw yellow is
    // unreadable on white and space-padded columns drift, so they get theme colours, their own spacing and real columns.
    const gui = e.surface !== 'terminal'
    const THEME: Record<string, string> = { yellow: 'warning', green: 'success', red: 'error', gray: 'inactive', cyan: 'suggestion' }
    const tone = (color: string) => (gui ? THEME[color] ?? color : color) as any
    // desktop: colour only where it means something. Every card is plain with a faint grey line; its state is a
    // small dot; only a session that needs you is filled, in a true yellow (see-through, so it reads light or dark)
    const DOT = { yellow: '#F2C200', green: '#2DA44E', red: '#CF222E', gray: '#8C959F' }
    // card border and soft fill per state; idle/done/closed stay unfilled. Panel = the faint grey page behind them
    const CARD = {
      yellow: { border: '#F2C200', fill: '#FFD60A30' },
      green: { border: '#2DA44E80', fill: '#2DA44E14' },
      red: { border: '#CF222E80', fill: '#CF222E14' },
      gray: { border: '#8C959F40', fill: undefined },
    }
    const PANEL = '#8C959F12'

    // one line, cut at the pane edge: a coloured mark, a bold name, dim detail
    const Line = (mark: string, color: string, name: string, detail = '') => (
      <Text wrap="truncate-end">
        <Text color={tone(color)}>{mark} </Text>
        <Text bold>{name}</Text>
        <Text dimColor>{detail}</Text>
      </Text>
    )
    const Sub = (text: string) => <Text dimColor wrap="truncate-end">{`  ${text}`}</Text>
    const Item = (...lines: any[]) => <Box flexDirection="column">{lines}</Box>

    const stuck = (quiet: number) => (level(quiet) === 'red' ? ' · stuck?' : level(quiet) === 'yellow' ? ' · quiet' : '')
    const jobRow = (j: Job) =>
      Item(Line('●', level(j.quiet), 'build', ` ${mins(j.ran)}${stuck(j.quiet)}`), Sub(j.prompt))
    // which agent and model, up front: the point is seeing where the work went
    const agentRow = (a: Helper) =>
      Item(Line('●', level(a.quiet), a.type || 'agent', `${a.model ? ` ${a.model}` : ''}${stuck(a.quiet)}`), Sub(`${mins(a.quiet)} · ${a.label}`))
    const workerRow = (x: Worker) => Line('●', 'green', toolName(x.tool), ` running ${mins(x.ran)}`)
    const shellRow = ({ s, state }: { s: Shell; state: string }) =>
      Item(
        Line('●', state === 'hung' ? 'red' : 'green', state === 'hung' ? 'shell still open' : 'command', state === 'hung' ? ' · check its log, then stop it' : ''),
        Sub(s.label),
      )
    // a hand-off sent to the background: still running, or its end as this session's shell record saw it
    const resultOf = (h: Handoff) => {
      if (h.status !== 'bg') return h.status
      if (w.workers.some(x => x.tool === h.tool && x.sessionId === h.sessionId)) return 'running'
      const ended = h.sessionId === w.me.id ? list.find(s => s.ended && preview(s.command) === h.command)?.ended : undefined
      return (ended && ENDED[ended]) || 'bg'
    }
    // the session it came from is its card; the line says only what was sent, how it ended and when
    const handoffRow = (h: Handoff) => {
      const status = resultOf(h)
      const [mark, color, word] = RESULT[status] ?? ['?', 'gray', ' · result not recorded']
      const took = h.secs >= 0 && h.status !== 'bg' ? ` · ${mins(h.secs)}` : ''
      return Line(mark, color, toolName(h.tool), `${word}${took} · ${mins(h.age)} ago`)
    }

    // every open session, each with its own state, its running work and its hand-offs of the last 30 min
    type Card = {
      name: string; live: boolean; status: string; state: string; needs: string; since: number; app: string
      jobs: Job[]; agents: Helper[]; workers: Worker[]; handoffs: Handoff[]
    }
    const cards = new Map<string, Card>()
    const card = (sid: string, name: string, live = true) => {
      const c = cards.get(sid) ??
        { name: name || 'Session not recorded', live, status: '', state: '', needs: '', since: -1, app: '', jobs: [], agents: [], workers: [], handoffs: [] }
      c.live = c.live || live
      cards.set(sid, c)
      return c
    }
    card(w.me.id, w.me.name || 'this session')
    for (const s of w.sessions)
      Object.assign(card(s.id, s.name), { name: s.name || cards.get(s.id)!.name, status: s.status, state: s.state, needs: s.needs, since: s.since, app: s.app ?? '' })
    for (const j of w.jobs) card(j.sessionId, j.session).jobs.push(j)
    for (const a of w.helpers.filter(a => !a.done)) card(a.sessionId, a.session).agents.push(a)
    for (const h of w.handoffs) card(h.sessionId, h.session, h.live).handoffs.push(h)
    // a running tool that already has a background hand-off line is shown once, by that line
    for (const x of w.workers)
      if (!w.handoffs.some(h => h.status === 'bg' && h.tool === x.tool && h.sessionId === x.sessionId)) card(x.sessionId, x.session).workers.push(x)

    const myShells = list.filter(s => !s.ended).map(s => ({ s, state: shellState(s, w.jobs, now) })).filter(x => x.state !== 'covered')
    const items = (c: Card) => c.jobs.length + c.agents.length + c.workers.length + c.handoffs.length
    const running = (c: Card) => c.jobs.length + c.agents.length + c.workers.length > 0
    const ago = (c: Card) => (c.since >= 0 ? ` ${mins(c.since)}` : '')
    // the border colour is the session's state: yellow needs you, red failed, green working, grey idle/done/closed
    const look = (c: Card): { words: string; color: string; rank: number } =>
      !c.live ? { words: 'closed', color: 'gray', rank: 6 }
        : c.state === 'blocked' || c.status === 'waiting' ? { words: 'needs you', color: 'yellow', rank: 0 }
        : c.state === 'failed' ? { words: 'failed', color: 'red', rank: 1 }
        : c.status === 'busy' || running(c) ? { words: 'working', color: 'green', rank: 2 }
        : c.status === 'shell' && c.state !== 'done' ? { words: 'running a command', color: 'green', rank: 3 }
        : c.status === 'shell' ? { words: 'done, a command still open', color: 'gray', rank: 4 }
        : c.state === 'done' ? { words: `done${ago(c)}`, color: 'gray', rank: 5 }
        : { words: `idle${ago(c)}`, color: 'gray', rank: 5 }
    const mine = cards.get(w.me.id)!
    const others = [...cards.entries()].filter(([sid]) => sid !== w.me.id).map(([, c]) => c)
      .sort((x, y) => look(x).rank - look(y).rank || items(y) - items(x))
    // a grey session with nothing to show is one line, not a card
    const quiet = others.filter(c => c.live && look(c).color === 'gray' && !items(c))
    const full = others.filter(c => !quiet.includes(c))

    const Card = (c: Card, isMine: boolean, extra: any[] = []) => {
      const rows = [...c.jobs.map(jobRow), ...extra, ...c.agents.map(agentRow), ...c.workers.map(workerRow), ...c.handoffs.map(handoffRow)]
      const { words, color } = look(c)
      // what a session waiting on you asks; a blocked job that wrote no question still says it is waiting
      const asks = color !== 'yellow' ? '' : c.needs ? `“${c.needs.slice(0, 160)}”` : 'waiting for your reply'
      const ask = color === 'yellow'
      const k = CARD[color as keyof typeof CARD] ?? CARD.gray
      // desktop: name, then "● status" under it (never wraps beside a long name), the question in plain italic
      if (gui) return (
        <Box flexDirection="column" borderStyle="round" borderColor={k.border}
          backgroundColor={k.fill} paddingX="md" paddingY="sm" marginBottom="sm" gap="sm">
          <Box flexDirection="column">
            <Text bold wrap="truncate-end" color={isMine ? tone('cyan') : undefined}>{c.name}</Text>
            <Text wrap="truncate-end" size="footnote">
              <Text color={DOT[color as keyof typeof DOT] ?? DOT.gray}>● </Text>
              <Text bold={ask} dimColor={!ask}>{words}</Text>
              <Text dimColor>{c.app ? ` · ${c.app}` : ''}</Text>
            </Text>
          </Box>
          {asks && <Text italic maxLines={4}>{asks}</Text>}
          {rows}
        </Box>
      )
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={color}
          borderDimColor={color === 'gray'} paddingX={1} marginBottom={1} gap={1}>
          {/* name and status on separate lines, so a narrow pane cuts the name, never the status */}
          <Box flexDirection="column">
            <Text bold wrap="truncate-end" color={isMine ? 'cyan' : undefined}>{c.name}</Text>
            <Text wrap="truncate-end" color={color} dimColor={color === 'gray'}>{`${words}${c.app ? ` · ${c.app}` : ''}`}</Text>
            {asks && <Text color="yellow">{asks}</Text>}
          </Box>
          {rows}
        </Box>
      )
    }
    // idle or finished sessions with nothing to show: one line each, the time first so it survives a narrow pane
    const quietRow = (c: Card) => gui ? (
      // a fixed-width time column, since spaces do not line up in a proportional font
      <Box flexDirection="row" gap="sm">
        <Box width={5}><Text dimColor tabular size="footnote">{c.since >= 0 ? mins(c.since) : ''}</Text></Box>
        <Text wrap="truncate-end">
          {c.name}
          <Text dimColor>{`${c.state === 'done' ? ' · done' : ''}${c.app ? ` · ${c.app}` : ''}`}</Text>
        </Text>
      </Box>
    ) : (
      <Text wrap="truncate-end">
        <Text dimColor>{`○ ${c.since >= 0 ? mins(c.since).padEnd(4) : '    '}`}</Text>
        <Text>{c.name}</Text>
        <Text dimColor>{`${c.state === 'done' ? ' · done' : ''}${c.app ? ` · ${c.app}` : ''}`}</Text>
      </Text>
    )

    const Heading = (text: string) => <Text bold dimColor size={gui ? 'caption' : undefined}>{text}</Text>
    return (
      <Box flexDirection="column" gap={gui ? 'xs' : 0} {...(gui
        ? { backgroundColor: PANEL, borderStyle: 'round', borderColor: PANEL, paddingX: 'md', paddingY: 'md', flexGrow: 1, minHeight: '100%' }
        : {})}>
        {Heading('THIS SESSION')}
        {Card(mine, true, myShells.map(shellRow))}
        {Heading('OTHER SESSIONS')}
        {full.map(c => Card(c, false))}
        {quiet.length > 0 && Heading('IDLE OR DONE')}
        {quiet.length > 0 && (gui
          ? <Box flexDirection="column" marginBottom="sm" gap="xs">{quiet.map(quietRow)}</Box>
          : <Box flexDirection="column">{quiet.map(quietRow)}</Box>)}
        {!others.length && <Text dimColor>No other sessions open.</Text>}
        <Text dimColor wrap="truncate-end" size={gui ? 'caption' : undefined}>
          {w.scanError ? `scan failed: ${w.scanError}` : `checked ${mins(Math.round((now - w.scannedAt) / 1000))} ago · hand-offs: last 30 min`}
        </Text>
      </Box>
    )
  })
}
