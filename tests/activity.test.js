import assert from 'node:assert/strict';
import test from 'node:test';
import { shellActivity, shellLabel } from '../mod-marketplace/plugins/sr-agent-map/hooks/activity.mjs';
import { graphRows } from '../mod-marketplace/plugins/sr-agent-map/hooks/graph.mjs';
import { mermaid, renderFlowchart } from '../mod-marketplace/plugins/sr-agent-map/hooks/mermaid.mjs';

test('bridge operations and wrapped function calls do not expose arguments', () => {
  const wrapper = 'bridge() { MSYS2_ARG_CONV_EXCL=\'*\' python "${CLAUDE_SKILL_DIR}/scripts/bridge.py" "$@"; }\n';
  for (const cmd of ['python ./opencode-bridge/scripts/bridge.py send --task-file private',
    'py -3 "C:\\User Data\\opencode-bridge\\scripts\\bridge.py" send', wrapper + 'bridge send']) {
    assert.equal(shellLabel('Bash', cmd), 'OpenCode bridge send');
  }
  assert.equal(shellLabel('Bash', wrapper + 'bridge status'), 'OpenCode bridge status');
  assert.equal(shellLabel('Bash', 'echo "python /opencode-bridge/scripts/bridge.py send"'), 'Bash');
  assert.equal(shellLabel('PowerShell', 'Get-Content private'), 'PowerShell');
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
