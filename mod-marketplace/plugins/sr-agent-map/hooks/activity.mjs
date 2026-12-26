const finalStates = new Set(['completed', 'failed', 'killed']);
const verbs = 'setup|sessions|create|send|status|history|reconcile';
const bridgeCommand = new RegExp('^(?:bridge|opencode-bridge)\\s+(' + verbs + ')\\b', 'i');
const scriptCommand = new RegExp('^(?:[^\\s]*[\\\\/])?(?:py|python(?:3(?:\\.\\d+)?)?)(?:\\.exe)?\\s+(?:-\\S+\\s+)*["\\x27]?([^\\s"\\x27]*?(?:opencode-bridge|\\$\\{CLAUDE_SKILL_DIR\\})[\\\\/]scripts[\\\\/]bridge\\.py|[^"\\x27]*?[\\\\/]opencode-bridge[\\\\/]scripts[\\\\/]bridge\\.py)["\\x27]?\\s+(' + verbs + ')\\b', 'i');

// Only retain a tool, known operation or script basename. Never keep the command line.
function operation(part) {
  const executable = part.match(/^(?:"([^"]+)"|'([^']+)'|([^\s]+))\s*(.*)$/);
  if (!executable) return '';
  const program = (executable[1] || executable[2] || executable[3]).split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '');
  const args = executable[4];
  if (/^(cd|pushd|popd|export|set|Set-Location|echo|Write-Output)$/i.test(program)) return '';
  if (/^(python[\d.]*|py|node|bash|sh|pwsh|powershell)$/i.test(program)) {
    const script = args.match(/^(?:-3[.\d]*\s+|-File\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))/i);
    const file = script && (script[1] || script[2] || script[3]).split(/[\\/]/).pop();
    if (file && /^[\p{L}\p{N}_.-]{1,52}\.(py|m?js|cjs|ps1|sh|ts)$/iu.test(file)) return file;
    if (/^-m\s+pytest\b/.test(args)) return 'pytest';
    return program;
  }
  if (/^(git|gh|npm|pnpm|yarn|npx|dotnet|docker|uv|cargo|mvn|go)$/i.test(program)) {
    const words = args.replace(/^-C\s+(?:"[^"]*"|'[^']*'|\S+)\s+/, '').split(/\s+/);
    const action = words[0];
    if (!/^(status|log|diff|show|add|commit|push|pull|fetch|switch|checkout|branch|rev-parse|worktree|ls-files|clone|restore|build|start|dev|ci|test|install|run|lint|publish|pack|pr|issue|api|playwright|vitest|tsc|pytest|compose|ps)$/i.test(action)) return program;
    const sub = /^(run|pr|issue|worktree|playwright|compose)$/.test(action) && /^[a-z][\w:.-]{0,31}$/i.test(words[1] ?? '') ? ' ' + words[1] : '';
    return program + ' ' + action + sub;
  }
  return /^[a-z][\w.-]{0,32}$/i.test(program) ? program : '';
}

function purpose(description, command) {
  if (typeof description !== 'string') return '';
  const value = description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
  if (!value || command?.includes(value) || /[=\\/@`]|--\w|\b(?:bearer|password|token|secret|api[-_ ]?key)\b|[\w-]{32,}/i.test(value)) return '';
  return value.slice(0, 64);
}

export function shellLabel(tool, command = '') {
  let name = '';
  for (let part of command.split(/(?:^|\r?\n|&&|;|\|\|)\s*/)) {
    part = part.trim().replace(/^(?:[\w]+=(?:'[^']*'|"[^"]*"|\S+)\s+)+/, '');
    const verb = part.match(scriptCommand)?.[2] ??
      (/(?:opencode-bridge|CLAUDE_SKILL_DIR\})[\\/]scripts[\\/]bridge\.py/i.test(command) ?
        part.match(bridgeCommand)?.[1] : part.match(/^opencode-bridge\s+(send|status|history|setup|sessions|create|reconcile)\b/i)?.[1]);
    if (verb) {
      const phase = verb === 'send' && part.match(/--phase(?:=|\s+)["']?(plan|build)\b/i);
      return 'OpenCode bridge ' + verb.toLowerCase() + (phase ? ' ' + phase[1] : '');
    }
    if (/^(?:wsl(?:\.exe)?\s+(?:(?:--exec|-e|--)\s+)?)?opencode(?:\.exe)?\s+run\b/i.test(part)) return 'OpenCode run';
    if (!name) name = operation(part.replace(/^&\s+/, ''));
  }
  return name || tool;
}

function shellName(tool, event) {
  const action = shellLabel(tool, event.command);
  const title = purpose(event.description, event.command);
  if (!title) return action;
  if (title.toLowerCase().includes(action.toLowerCase())) return title;
  return action === tool ? title : action + ' · ' + title;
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
    shells.set(id, { id, number: serial, tool, parentId: event.agentId, name: shellName(tool, event),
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
        shells.set(id, { id, number: ++serial, tool: 'Shell', taskId: task.id, background: true, snapshotOnly: true,
          name: shellName('Shell', task), parentId: task.parentId || 'unobserved:' + task.id,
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
    ({ ...shell, title: shell.name, name: 'S' + shell.number + (shell.background ? ' BG' : '') + ' · ' + shell.name })) };
}
