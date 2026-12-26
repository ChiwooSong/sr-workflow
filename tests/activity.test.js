import assert from 'node:assert/strict';
import test from 'node:test';
import { shellActivity, shellLabel } from '../mod-marketplace/plugins/sr-agent-map/hooks/activity.mjs';
import { graphRows } from '../mod-marketplace/plugins/sr-agent-map/hooks/graph.mjs';
import { fitChart, historyLine, mermaid, paneChart, renderFlowchart } from '../mod-marketplace/plugins/sr-agent-map/hooks/mermaid.mjs';

test('bridge operations and wrapped function calls do not expose arguments', () => {
  const wrapper = 'bridge() { MSYS2_ARG_CONV_EXCL=\'*\' python "${CLAUDE_SKILL_DIR}/scripts/bridge.py" "$@"; }\n';
  for (const cmd of ['python ./opencode-bridge/scripts/bridge.py send --task-file private',
    'py -3 "C:\\User Data\\opencode-bridge\\scripts\\bridge.py" send', wrapper + 'bridge send']) {
    assert.equal(shellLabel('Bash', cmd), 'OpenCode bridge send');
  }
  assert.equal(shellLabel('Bash', wrapper + 'bridge status'), 'OpenCode bridge status');
  assert.equal(shellLabel('Bash', 'echo "python /opencode-bridge/scripts/bridge.py send"'), 'Bash');
  assert.equal(shellLabel('PowerShell', 'Get-Content private'), 'Get-Content');
});

test('nested foreground and background jobs keep their owner and real terminal status', () => {
  const state = shellActivity();
  const parent = { id: 'a', name: 'Implement', status: 'running' };
  const child = { id: 'b', parentId: 'a', name: 'Review', status: 'waiting' };
  const id = state.start('Bash', { agentId: 'b', command: 'python ./opencode-bridge/scripts/bridge.py send', run_in_background: true });
  const notify = { origin: { kind: 'task-notification' }, text: '<task-notification><task-id>bg1</task-id><status>failed</status></task-notification>' };
  state.notification(notify);
  state.snapshot([{ id: 'bg1', type: 'shell', status: 'running' }]);
  state.finish(id, { result: { backgroundTaskId: 'bg1' } });
  state.notification({ ...notify, origin: { kind: 'user' } });
  assert.equal(state.rows().length, 1);
  assert.equal(state.rows()[0].status, 'failed');
  const doc = mermaid(graphRows([parent, child, ...state.rows()]));
  assert.match(doc, /main --> n0/);
  assert.match(doc, /n0 --> n1/);
  assert.match(doc, /n1 --> n2/);
  const chart = renderFlowchart(doc);
  assert.match(chart, /OpenCode bridge send/);
  assert.match(chart, /▼/);
  const fg = state.start('PowerShell', { command: 'Write-Output secret' });
  state.finish(fg, { isError: true });
  assert.equal(state.rows().at(-1).status, 'failed');
  const later = state.start('Bash', {});
  state.finish(later, { result: { backgroundTaskId: 'later' } });
  assert.equal(state.rows().at(-1).status, 'running');
  state.notification({ ...notify, text: notify.text.replace('bg1','later').replace('failed','completed') });
  assert.equal(state.rows().at(-1).status, 'completed');
});

test('two live jobs remain identifiable above seven finished checks in a narrow pane', () => {
  const state = shellActivity();
  const bg = state.start('Bash', { command: 'npm run dev -- --port 3000', description: 'Start portal' });
  state.finish(bg, { result: { backgroundTaskId: 'bg1' } });
  for (let i = 0; i < 7; i++) {
    const step = state.start('Bash', { command: 'git status --short' });
    state.finish(step, { result: {} });
  }
  state.start('Bash', { command: 'cd app && python tests/journey_rolemapping.py --token secret',
    description: '역할 매핑 검증' });
  const rows = graphRows(state.rows());
  const chart = paneChart(rows);
  const view = fitChart(chart, 52);
  assert.match(view, /S1 BG · npm run dev · Start portal/);
  assert.match(view, /S9 · journey_rolemapping.py · 역할 매핑/);
  assert.equal(view.match(/Main Claude/g).length, 1);
  assert.equal(chart.recent.length, 1);
  assert.equal(chart.omitted, 0);
  assert.match(historyLine(chart.recent[0], 52), /Completed ×7 .*git status/);
  assert.doesNotMatch(mermaid(rows), /--port|3000|secret|token/);
  assert.equal((mermaid(rows).match(/git status/g) || []).length, 7);
});

test('separate owners, failures and repeated running calls stay distinct', () => {
  const state = shellActivity();
  const agents = ['one','two'].map(id => ({ id, name: id, status: 'running' }));
  for (const agent of agents) {
    for (const status of ['failed','completed','running','running']) {
      const id = state.start('PowerShell', { agentId: agent.id, command: 'dotnet test --filter sensitive', description: 'token=private' });
      if (status !== 'running') state.finish(id, { isError: status === 'failed' });
    }
  }
  const chart = paneChart(graphRows([...agents, ...state.rows()]));
  assert.equal(chart.visible.length, 6);
  assert.equal(chart.recent.length, 4);
  assert.deepEqual(chart.recent.slice(0, 2).map(row => row.status), ['failed','failed']);
  assert.doesNotMatch(JSON.stringify(chart), /sensitive|private/);
});
