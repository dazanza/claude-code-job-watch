import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'job-watch',
  component: 'Pane',
  requestId: 'job-watch',
  props: { title: 'Running work', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const SCAN = {
  me: { id: 's-me', name: 'Checkout redesign' },
  // every open session, each with its own status; s-old is closed so it has none
  sessions: [
    { id: 's-me', name: 'Checkout redesign', status: 'busy', since: 5, state: 'working', needs: '' },
    { id: 's-data', name: 'Data pipeline', status: 'shell', since: 20, state: 'working', needs: '' },
    { id: 's-docs', name: 'Docs site', status: 'busy', since: 3, state: 'working', needs: '' },
    { id: 's-notes', name: 'Notes app', status: 'idle', since: 300, state: '', needs: '' },
    { id: 's-audit', name: 'Site audit', status: 'idle', since: 740, state: 'done', needs: '', app: 'desktop app' },
    // waiting on the user: a written question, a permission prompt, and a blocked job that wrote no question
    { id: 's-ask', name: 'Bot setup', status: 'idle', since: 60, state: 'blocked', needs: 'run all three checks, or stop here?' },
    { id: 's-perm', name: 'Deploy fix', status: 'waiting', since: 10, state: 'working', needs: 'permission prompt' },
    { id: 's-mute', name: 'Release notes', status: 'idle', since: 30, state: 'blocked', needs: '' },
    { id: 's-bad', name: 'Broken run', status: 'idle', since: 90, state: 'failed', needs: '' },
    { id: 's-cmd', name: 'Build server', status: 'shell', since: 15, state: 'working', needs: '' },
  ],
  jobs: [{ pid: 1, ran: 600, cwd: '/x/shop', prompt: '/implement 106 build', quiet: 30, sessionId: 's-me', session: 'Checkout redesign' }],
  agents: [
    { id: 'a1', label: 'Build #77 email steps', type: 'coder', model: 'sonnet 5.5', sessionId: 's-data', session: 'Data pipeline', done: false, quiet: 1300 },
    { id: 'a2', label: 'Fix the queue', type: 'Engineer', model: 'opus 5.5', sessionId: 's-notes', session: 'Notes app', done: true, quiet: 60 },
  ],
  workers: [
    { pid: 7, tool: 'codex', ran: 200, command: '/opt/homebrew/bin/codex exec fix lint', sessionId: 's-me', session: 'Checkout redesign' },
    { pid: 8, tool: 'gemini', ran: 40, command: '/usr/local/bin/agy -p research pricing', sessionId: 's-docs', session: 'Docs site' },
  ],
  handoffs: [
    { tool: 'codex', status: 'ok', secs: 42, command: 'cd /x && codex exec fix lint', age: 120, sessionId: 's-me', session: 'Checkout redesign', live: true },
    { tool: 'gemini', status: 'fail', secs: 3, command: 'agy -p research', age: 300, sessionId: 's-docs', session: 'Docs site', live: true },
    { tool: 'qwen-mlx', status: '', secs: -1, command: 'curl -s localhost:8321/v1/chat', age: 900, sessionId: 's-old', session: 'Old session', live: false },
    // sent to the background: this session's (its end comes from the shell record), one still running, one unknown
    { tool: 'mlx-skill', status: 'bg', secs: 180, command: 'mlx-skill --skill copy-editing --prompt hi', age: 400, sessionId: 's-me', session: 'Checkout redesign', live: true },
    { tool: 'gemini', status: 'bg', secs: 0, command: 'agy -p long research', age: 30, sessionId: 's-docs', session: 'Docs site', live: true },
    { tool: 'apfel', status: 'bg', secs: 0, command: 'apfel-try classify', age: 600, sessionId: 's-notes', session: 'Notes app', live: true },
  ],
}

test('one card per session: its running work and its hand-offs, no command lines', async ($, on) => {
  const runs: (readonly string[])[] = []
  on('command.register', () => ({ value: { command: 'jobs' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data/job-watch' } }))
  on('process.run', (_, e) => {
    runs.push(e.argv)
    return { value: { exitCode: 0, stdout: JSON.stringify(SCAN), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/home/u/.claude/projects/x/s-me.jsonl' } }) as any)
  on('clock.every', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  on('tool.call', () => ({ result: { backgroundTaskId: 'b9' }, text: 'running in background' }) as any)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // this session sends mlx-skill to the background, then hears it finished cleanly
  await $.tool.call({ tool: 'Bash', command: 'mlx-skill --skill copy-editing --prompt hi', description: 'mlx' } as any)
  const done = '<task-notification><task-id>b9</task-id><status>completed</status><summary>done (exit code 0)</summary></task-notification>'
  await $.session.append({ message: { type: 'system', content: [{ type: 'text', text: done }] } } as any)
  await $.command.run({ command: 'jobs', args: '' } as any)

  // the hand-off was appended to the mod's own log, as one JSON line, in its data folder
  const write = runs.find(a => a[0] === '/bin/sh')!
  expect(write.at(-1)).toBe('/data/job-watch/handoffs.jsonl')
  const row = JSON.parse(write.at(-2)!)
  expect([row.tool, row.status, row.command, row.sessionId]).toEqual(['mlx-skill', 'bg', 'mlx-skill --skill copy-editing --prompt hi', 's-me'])
  // the scanner is the mod's own file, told where that log lives
  expect(runs.find(a => String(a[2]).endsWith('/scan.py'))?.[3]).toBe('/data/job-watch')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const line = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    // a card's name, then its status on the next line, so a narrow pane never cuts the status
    // (the desktop puts a coloured dot before it: "● working")
    const status = (name: string) => texts[texts.indexOf(name) + 1]?.replace(/^● /, '').replace(/ · desktop app$/, '')
    expect(await line(/^THIS SESSION/)).toBe('THIS SESSION')
    expect(status('Checkout redesign')).toBe('working')
    expect(status('Data pipeline')).toBe('working') // its helper agent is running
    expect(status('Build server')).toBe('running a command')
    expect(status('Docs site')).toBe('working')
    expect(status('Notes app')).toBe('idle 5m')
    expect(status('Bot setup')).toBe('needs you')
    expect(await line(/three checks/)).toBe('“run all three checks, or stop here?”')
    expect(status('Deploy fix')).toBe('needs you')
    expect(await line(/^“permission prompt/)).toBe('“permission prompt”')
    expect(status('Release notes')).toBe('needs you')
    const rn = texts.indexOf('Release notes')
    expect(texts.slice(rn, rn + 6)).toContain('waiting for your reply')
    expect(status('Broken run')).toBe('failed')
    expect(status('Old session')).toBe('closed')
    // an idle or finished session with nothing to show is one line, under its own heading
    expect(await line(/^IDLE OR DONE/)).toBe('IDLE OR DONE')
    if (surface === 'terminal') expect(await line(/^○.*Site audit/)).toBe('○ 12m Site audit · done · desktop app')
    else {
      // the desktop lines the times up in their own column instead of padding with spaces
      expect(await line(/^Site audit/)).toBe('Site audit · done · desktop app')
      expect(await line(/^12m$/)).toBe('12m')
      // the question in plain text; cards filled by state: yellow needs you, green working, red failed, grey none
      const ask = await ui.find({ type: 'Text', text: /three checks/ }) as any
      expect(ask?.props?.color).toBeUndefined()
      const fills = (await ui.findAll({ type: 'Box' }) as any[]).map(b => b.props?.backgroundColor).filter(Boolean)
      expect(fills.filter(f => f === '#FFD60A30').length).toBe(3) // Bot setup, Deploy fix, Release notes
      expect(fills).toContain('#2DA44E14')
      expect(fills).toContain('#CF222E14') // Broken run
      expect(fills[0]).toBe('#8C959F12') // the faint grey page behind every card
    }
    // helper agent: its type and model on the first line, how long and its task under it
    expect(await line(/coder/)).toBe('● coder sonnet 5.5 · stuck?')
    expect(await line(/Build #77/)).toBe('  22m · Build #77 email steps')
    // a running tool with no hand-off line shows as running; one with a hand-off line shows once
    expect(await line(/Codex running/)).toBe('● Codex running 3m')
    expect(await line(/^● Gemini/)).toBeFalsy()
    // hand-offs: tool, result, how long it took, how long ago — no command or folder
    expect(await line(/^✓ Codex/)).toBe('✓ Codex · 42s · 2m ago')
    expect(await line(/^✗ Gemini/)).toBe('✗ Gemini (agy) · failed · 3s · 5m ago')
    expect(await line(/^▶ Gemini/)).toBe('▶ Gemini (agy) · running · 30s ago')
    expect(await line(/MLX skill/)).toBe('✓ MLX skill · 7m ago')
    expect(await line(/apfel/)).toBe('? apfel · result unknown · 10m ago')
    expect(await line(/MLX server/)).toBe('? MLX server · result not recorded · 15m ago')
    expect(await line(/codex exec|agy -p|localhost/)).toBeFalsy()
    expect(await line(/Fix the queue/)).toBeFalsy()
  }
})
