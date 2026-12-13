const finalStates = new Set(['completed', 'failed', 'killed']);
const verbs = 'setup|sessions|create|send|status|history|reconcile';
const bridgeCommand = new RegExp('^(?:bridge|opencode-bridge)\\s+(' + verbs + ')\\b', 'i');
const scriptCommand = new RegExp('^(?:[^\\s]*[\\\\/])?(?:py|python(?:3(?:\\.\\d+)?)?)(?:\\.exe)?\\s+(?:-\\S+\\s+)*["\\x27]?([^\\s"\\x27]*?(?:opencode-bridge|\\$\\{CLAUDE_SKILL_DIR\\})[\\\\/]scripts[\\\\/]bridge\\.py|[^"\\x27]*?[\\\\/]opencode-bridge[\\\\/]scripts[\\\\/]bridge\\.py)["\\x27]?\\s+(' + verbs + ')\\b', 'i');

// Inspect executable positions only. Neither command arguments nor shell output are retained.
export function shellLabel(tool, command = '') {
  for (let part of command.split(/(?:^|\r?\n|&&|;|\|\|)\s*/)) {
    part = part.trim().replace(/^(?:[\w]+=(?:'[^']*'|"[^"]*"|\S+)\s+)+/, '');
    const verb = part.match(scriptCommand)?.[2] ??
      (/(?:opencode-bridge|CLAUDE_SKILL_DIR\})[\\/]scripts[\\/]bridge\.py/i.test(command) ?
        part.match(bridgeCommand)?.[1] : part.match(/^opencode-bridge\s+(send|status|history|setup|sessions|create|reconcile)\b/i)?.[1]);
    if (verb) return 'OpenCode bridge ' + verb.toLowerCase();
    if (/^(?:wsl(?:\.exe)?\s+(?:(?:--exec|-e|--)\s+)?)?opencode(?:\.exe)?\s+run\b/i.test(part)) return 'OpenCode run';
  }
  return tool;
}

export function shellActivity() {
  let serial = 0;
  const shells = new Map();
  const tasks = new Map();
  // A notification or Stop snapshot can arrive before the tool returns its task ID.
  const early = new Map();

  function prune() {
    if (shells.size <= 150) return;
    for (const [id, shell] of shells) {
      if (shells.size <= 150) break;
      if (finalStates.has(shell.status) || shell.status === 'unknown') {
        shells.delete(id);
        if (shell.taskId) tasks.delete(shell.taskId);
      }
    }
  }

  function start(tool, event) {
    const id = 'shell:' + ++serial;
    shells.set(id, { id, parentId: event.agentId, name: shellLabel(tool, event.command),
      background: event.run_in_background === true, status: 'running' });
    prune();
    return id;
  }

  function observed(taskId, status) {
    if (!taskId || !['running', 'completed', 'failed', 'killed'].includes(status)) return;
    const shell = shells.get(tasks.get(taskId));
    if (shell) {
      if (!finalStates.has(shell.status)) shell.status = status;
    } else {
      if (!finalStates.has(early.get(taskId))) early.set(taskId, status);
      if (early.size > 150) early.delete(early.keys().next().value);
    }
  }

  function finish(id, answer) {
    const shell = shells.get(id);
    if (!shell) return;
    const result = answer?.result;
    if (answer?.deny || answer?.isError || result?.interrupted) {
      shell.status = result?.interrupted ? 'killed' : 'failed';
    } else if (result?.backgroundTaskId) {
      shell.taskId = result.backgroundTaskId;
      shell.background = true;
      const snapshotId = tasks.get(shell.taskId);
      const prior = shells.get(snapshotId);
      if (prior?.snapshotOnly) shells.delete(snapshotId);
      tasks.set(shell.taskId, id);
      shell.status = prior?.status ?? early.get(shell.taskId) ?? 'running';
      early.delete(shell.taskId);
    } else {
      shell.status = 'completed';
    }
    prune();
  }

  function snapshot(taskList) {
    for (const task of taskList ?? []) {
      if (!['shell', 'local_bash'].includes(task.type) || !task.id) continue;
      if (!tasks.has(task.id)) {
        const id = 'task:' + task.id;
        shells.set(id, { id, taskId: task.id, background: true, snapshotOnly: true,
          name: shellLabel('Shell', task.command), parentId: task.parentId || 'unobserved:' + task.id,
          status: early.get(task.id) ?? 'unknown' });
        tasks.set(task.id, id);
        early.delete(task.id);
      }
      observed(task.id, task.status);
    }
    prune();
  }
  function notification(event) {
    if (event.origin?.kind !== 'task-notification') return;
    const tag = event.text?.match(/<task-notification>([\s\S]*?)<\/task-notification>/)?.[1];
    if (!tag) return;
    observed(tag.match(/<task-id>([^<]+)<\/task-id>/)?.[1], tag.match(/<status>(completed|failed|killed)<\/status>/)?.[1]);
  }
  return { start, finish, observed, snapshot, notification, rows: () => [...shells.values()].map(shell =>
    ({ ...shell, name: shell.name + (shell.background ? ' (background)' : '') })) };
}
