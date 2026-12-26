import { graphRows, readPlan, summarize, updateAgents } from './graph.mjs';
import { shellActivity } from './activity.mjs';
import { fitChart, historyLine, mermaid, paneChart } from './mermaid.mjs';

const paneId = 'agent-map';

export function register(on) {
  let agents = [];
  let plan = [];
  let timer;
  let generation = 0;
  let refreshQueue = Promise.resolve();
  let unavailable = false;
  let shells = shellActivity();
  let cachedSource;
  let drawing;
  const allRows = () => graphRows([...agents, ...shells.rows()]);

  function refresh(live) {
    const epoch = generation;
    const settled = live.then(value => ({ value }), () => ({ error: true }));
    refreshQueue = refreshQueue.then(async () => {
      if (epoch !== generation) return;
      const result = await settled;
      if (epoch === generation) {
        unavailable = result.error === true;
        if (!unavailable) {
          agents = updateAgents(agents, result.value);
          shells.snapshot(result.value.filter(item => item.kind === 'local_bash').map(item => ({ ...item, type: 'shell' })));
        }
      }
    }).catch(() => { if (epoch === generation) unavailable = true; });
    return refreshQueue;
  }

  function planStatus(item, rows) {
    const agent = rows.find(row => row.id === item.agentId);
    if (agent) return agent.statusLabel;
    if (item.agentId) return 'Linked agent not observed';
    return 'Planned';
  }

  function asText() {
    const rows = allRows();
    const output = [unavailable ? 'Agent data unavailable' : summarize(rows), '', 'Main Claude'];
    for (const row of rows) {
      output.push(row.prefix + row.name + ' — ' + row.statusLabel + ' [' + row.id + ']' +
        (row.tool ? ' [' + row.tool + ']' : '') +
        (row.taskId ? ' [task: ' + row.taskId + ']' : '') +
        (row.parentKnown ? '' : ' (parent not observed)'));
    }
    if (plan.length) {
      output.push('', 'Registered plan');
      for (const item of plan) {
        output.push(item.id + ': ' + item.title + ' — ' + planStatus(item, rows) +
          (item.dependsOn.length ? ' · after ' + item.dependsOn.join(', ') : ''));
      }
    }
    return output.join('\n');
  }

  on('session.start', async ($, event, next) => {
    const result = await next(event);
    await $.command.register({ name: 'agent-map', description: 'Show the live agent and shell flowchart', argumentHint: '[mermaid | text | plan <JSON>]' });
    await refresh($.agent.list());
    return result;
  });

  on('agent.spawn', async ($, event, next) => {
    const result = await next(event);
    if (result.agentId && !agents.some(agent => agent.id === result.agentId)) {
      agents.push({ id: result.agentId, parentId: event.parentAgentId, name: event.subagentType || 'Subagent', status: 'running' });
    }
    await refresh($.agent.list());
    return result;
  }).catch(($, event, next) => next(event));
  on('turn.complete', async ($, event, next) => {
    const result = await next(event);
    await refresh($.agent.list());
    return result;
  });

  for (const tool of ['Bash', 'PowerShell']) {
    on('tool.call', { tool }, async ($, event, next) => {
      const current = shells;
      const id = current.start(tool, event);
      try {
        const answer = await next(event);
        current.finish(id, answer);
        return answer;
      } catch (error) {
        current.finish(id, { isError: true });
        throw error;
      }
    });
  }
  on('prompt.submit', ($, event, next) => {
    shells.notification(event);
    return next(event);
  });
  on('classic.Stop', ($, event, next) => {
    shells.snapshot(event.background_tasks);
    return next(event);
  });
  on('classic.SubagentStop', ($, event, next) => {
    shells.snapshot(event.background_tasks);
    return next(event);
  });
  on('ui.render', { component: 'UserMessage' }, ($, event, next) => {
    if (event.props?.task) shells.observed(event.props.task.id, event.props.task.status);
    return next(event);
  });

  on('command.run', { command: 'agent-map' }, async ($, event) => {
    const args = (event.args ?? '').trim();
    if (args.startsWith('plan ')) {
      try {
        plan = readPlan(args.slice('plan '.length));
      } catch (error) {
        return { text: 'Plan unchanged: ' + error.message };
      }
      await $.ui.invalidate('ui.render');
      return { text: plan.length ? 'Session plan registered. Open /agent-map to see it.' : 'Session plan cleared.' };
    }
    if (args && args !== 'text' && args !== 'mermaid') return { text: 'Usage: /agent-map [mermaid | text | plan <JSON array>]' };
    await refresh($.agent.list());
    if (args === 'text') return { text: asText() };
    if (args === 'mermaid') return { text: mermaid(allRows(), plan) };
    const opened = await $.ui.open({ id: paneId, title: 'Agent Map', rows: 22, columns: 80, focus: true });
    if (!opened.isPlaced) return { text: asText() };
    await $.ui.invalidate('ui.render');
    timer?.cancel();
    timer = $.clock.every(1000, async () => {
      await refresh($.agent.list());
      await $.ui.invalidate('ui.render');
    });
    return {};
  });

  on('ui.render', { component: 'Pane', requestId: paneId }, ($, event) => {
    const { Box, Text } = $.ui.resolve(event);
    const rows = allRows();
    const chart = paneChart(rows);
    const columns = event.props?.bodyColumns || 80;
    const cacheKey = columns + '/' + chart.source;
    if (cachedSource !== cacheKey) {
      try { drawing = fitChart(chart, columns); }
      catch { drawing = chart.source; }
      cachedSource = cacheKey;
    }
    return Box({
      flexDirection: 'column',
      children: [
        Text({ bold: true, children: unavailable ? 'Agent data unavailable' : summarize(rows) }),
        ...(drawing ? [Text({ children: drawing })] : []),
        ...(chart.recent.length ? [
          Text({ bold: true, children: 'Recent shell activity' }),
          ...chart.recent.map(row => Text({
            color: row.status === 'failed' ? 'red' : row.status === 'completed' ? 'green' : 'yellow',
            children: historyLine(row, columns),
          })),
        ] : []),
        ...(chart.omitted ? [Text({ dimColor: true, children: chart.omitted + ' more · /agent-map text' })] : []),
        ...(plan.length ? [
          Text({ bold: true, children: 'Registered plan' }),
          ...plan.map(item => Box({
            borderStyle: 'single', flexDirection: 'column', paddingX: 1,
            children: [
              Text({ children: item.title + ' [' + item.id + ']' }),
              Text({ dimColor: true, children: planStatus(item, rows) }),
              ...(item.dependsOn.length ? [Text({ dimColor: true, children: 'After ' + item.dependsOn.join(', ') })] : []),
            ],
          })),
        ] : []),
      ],
    });
  });

  on('ui.close', async ($, event, next) => {
    if (event.id === paneId) {
      timer?.cancel();
      timer = undefined;
    }
    return next(event);
  }).catch(($, event, next) => next(event));
  on('session.end', async ($, event, next) => {
    timer?.cancel();
    timer = undefined;
    generation++;
    agents = [];
    shells = shellActivity();
    cachedSource = undefined;
    plan = [];
    unavailable = false;
    return next(event);
  });
}
