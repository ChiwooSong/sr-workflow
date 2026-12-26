import { expect, mock, test } from 'claude-code/testing';

test('a bridge dispatch stays running after its shell returns a background task ID', async ($, on) => {
  on('agent.list', () => ({ value: [] }));
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg42' } }));
  await $.tool.call({ tool: 'Bash', command: 'python ./opencode-bridge/scripts/bridge.py send', run_in_background: true });
  const before = await $.command.run({ command: 'agent-map', args: 'text' });
  expect(before.text).toContain('S1 BG · OpenCode bridge send — Running');
  expect(before.text).toContain('[task: bg42]');
});

const pane = {
  plugin: 'sr-agent-map',
  component: 'Pane',
  requestId: 'agent-map',
  surface: 'terminal',
  viewport: { columns: 120, rows: 30 },
  props: {
    title: 'Subagent workflow', isFocused: true, bodyColumns: 52,
    placement: 'dock', scroll: { offset: 0, bodyRows: 18 }, view: {},
  },
} as const;

test('the pane shows the purpose and groups repeated successful checks', async ($, on) => {
  on('agent.list', () => ({ value: [] }));
  on('ui.open', () => ({ value: { isPlaced: true, placement: 'dock' } }));
  on('tool.call', { tool: 'Bash' }, ($, event) => ({
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: event.run_in_background ? 'bg42' : undefined },
  }));
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', description: 'Start portal', run_in_background: true });
  for (let i = 0; i < 7; i++) await $.tool.call({ tool: 'Bash', command: 'git status --short' });
  await $.command.run({ command: 'agent-map', args: '' });
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: 'Text', text: '1 running · 1 background' })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: 'Completed ×7  S8 · git status' })).toBeDefined();
  const full = await $.command.run({ command: 'agent-map', args: 'text' });
  expect(full.text).toContain('S1 BG · npm run dev · Start portal');
  expect(full.text).toContain('S2 · git status');
  expect(full.text).toContain('S8 · git status');
  await ui.unmount();
});

test('the pane updates as nested and parallel subagents run', async ($, on) => {
  const clock = mock.clock(on);
  let registered = '';
  let agents = [
    { id: 'parent', description: 'Review', kind: 'local_agent', status: 'running' },
    { id: 'child', parentId: 'parent', description: 'Find worktrees', kind: 'local_agent', status: 'waiting' },
    { id: 'sibling', description: 'Check docs', kind: 'local_agent', status: 'running' },
    { id: 'other', description: 'Background shell', kind: 'local_bash', status: 'running' },
  ];
  on('session.start', () => ({ cwd: '/work' }));
  on('command.register', ($, event) => {
    registered = event.name;
    return { value: undefined };
  });
  on('agent.list', () => ({ value: agents }));
  on('ui.open', () => ({ value: { isPlaced: true, placement: 'dock' } }));
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' });
  expect(registered).toBe('agent-map');
  await $.command.run({ command: 'agent-map', args: '' });
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: 'Text', text: '3 running · 1 background' })).toBeDefined();
  const diagram = (await $.command.run({ command: 'agent-map', args: 'mermaid' })).text;
  expect(diagram).toContain('flowchart TD');
  expect(diagram).toContain('n0 --> n1');
  expect(diagram).toContain('S1 BG · Background shell - Running');

  agents = agents.map(agent => ({ ...agent, status: agent.id === 'child' ? 'running' : 'completed' }));
  await clock.advance(1000);
  expect(await ui.find({ type: 'Text', text: '1 running' })).toBeDefined();
  agents = [];
  const result = await $.command.run({ command: 'agent-map', args: 'text' });
  expect(result.text).toContain('Review — Completed [parent]');
  expect(result.text).toContain('Find worktrees — Last status unknown [child]');
  await ui.unmount();
});

test('registered plan shows explicit dependencies and survives an invalid replacement', async ($, on) => {
  on('agent.list', () => ({ value: [{ id: 'a', description: 'Review', kind: 'local_agent', status: 'completed' }] }));
  on('ui.open', () => ({ value: { isPlaced: false } }));
  const plan = [{ id: 'review', title: 'Review', agentId: 'a' }, { id: 'test', title: 'Test', dependsOn: ['review'] }];
  await $.command.run({ command: 'agent-map', args: 'plan ' + JSON.stringify(plan) });
  const invalid = [{ id: 'cycle', title: 'Cycle', dependsOn: ['cycle'] }];
  const error = await $.command.run({ command: 'agent-map', args: 'plan ' + JSON.stringify(invalid) });
  expect(error.text).toContain('Plan unchanged');
  const fallback = await $.command.run({ command: 'agent-map', args: '' });
  expect(fallback.text).toContain('review: Review — Completed');
  const diagram = await $.command.run({ command: 'agent-map', args: 'mermaid' });
  expect(diagram.text).toContain('p0 -.-> p1');
  const result = await $.command.run({ command: 'agent-map', args: 'text' });
  expect(result.text).toContain('review: Review — Completed');
  expect(result.text).toContain('test: Test — Planned · after review');
});
