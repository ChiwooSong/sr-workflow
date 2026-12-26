import { renderFlowchart } from '../vendor/flowchart.mjs';
import { graphRows } from './graph.mjs';

// Labels are plain text. Restrict syntax before placing user-authored names in Mermaid.
function label(text) {
  return text.replace(/[^\p{L}\p{N}\p{M} ·.,:_+()/-]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function mermaid(rows, plan = []) {
  const lines = ['flowchart TD', '  main["Main Claude"]'];
  const ids = new Map(rows.map((row, index) => [row.id, 'n' + index]));
  const missing = new Map();
  for (const row of rows) {
    const id = ids.get(row.id);
    lines.push('  ' + id + '["' + label(row.name) + ' - ' + label(row.statusLabel) + '"]');
    let parent = 'main';
    if (row.parentId) {
      parent = ids.get(row.parentId);
      if (!parent) {
        if (!missing.has(row.parentId)) {
          missing.set(row.parentId, 'u' + missing.size);
          lines.push('  ' + missing.get(row.parentId) + '["Parent outside view"]');
        }
        parent = missing.get(row.parentId);
      }
    }
    lines.push('  ' + parent + ' --> ' + id);
  }
  const planIds = new Map(plan.map((item, index) => [item.id, 'p' + index]));
  for (const item of plan) {
    const id = planIds.get(item.id);
    lines.push('  ' + id + '["Plan: ' + label(item.title) + '"]');
    for (const dep of item.dependsOn) lines.push('  ' + planIds.get(dep) + ' -.-> ' + id);
    if (ids.has(item.agentId)) lines.push('  ' + id + ' -.-> ' + ids.get(item.agentId));
  }
  return lines.join('\n');
}

// Preserve the owner chain of live jobs. Keep shell history out of the layout.
export function paneChart(rows) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const selected = new Set();
  function include(row) {
    if (!row || selected.has(row)) return;
    selected.add(row);
    include(byId.get(row.parentId));
  }
  const active = rows.filter(row => ['running', 'waiting', 'pending', 'paused'].includes(row.status));
  active.forEach(include);
  if (!active.length) rows.filter(row => !row.tool).slice(-5).forEach(include);
  const visible = graphRows([...selected]);
  const history = new Map();
  const past = rows.filter(row => row.tool && !selected.has(row)).sort((a, b) => b.number - a.number);
  for (const row of past) {
    const key = JSON.stringify([row.parentId, row.tool, row.title, row.status, row.background]);
    if (history.has(key)) {
      history.get(key).count++;
      continue;
    }
    const owner = row.parentId ? byId.get(row.parentId)?.name || 'Unseen parent' : '';
    history.set(key, { ...row, owner, count: 1 });
  }
  const groups = [...history.values()];
  const recent = groups.filter(row => row.status !== 'completed').slice(0, 3);
  for (const row of groups) {
    if (recent.length === 5) break;
    if (!recent.includes(row)) recent.push(row);
  }
  const omitted = rows.length - visible.length - recent.reduce((total, row) => total + row.count, 0);
  return { source: mermaid(visible), visible, recent, omitted };
}

const width = text => [...text].reduce((n, char) => n + (char.codePointAt(0) > 0x2fff ? 2 : 1), 0);
function clip(text, limit) {
  if (width(text) <= limit) return text;
  let out = '';
  for (const char of text) {
    if (width(out + char) >= limit) break;
    out += char;
  }
  return out + '…';
}

export function historyLine(row, columns) {
  const count = row.count > 1 ? ' ×' + row.count : '';
  const status = row.statusLabel + count;
  const owner = row.owner ? clip(row.owner, Math.floor(columns / 4)) + ' → ' : '';
  return status + '  ' + owner + clip(row.name, columns - width(status + owner) - 2);
}

export function fitChart(chart, columns) {
  if (!chart.visible.length) return '';
  if (chart.visible.length <= 12 && !/[\u3000-\uFFFF]/u.test(chart.source)) {
    const drawing = renderFlowchart(chart.source);
    if (drawing.split('\n').every(line => width(line.trimEnd()) <= columns)) {
      return drawing.split('\n').map(line => line.trimEnd()).join('\n');
    }
  }
  const lines = chart.visible.map(row => {
    const prefix = row.parentKnown ? row.prefix : 'Unseen parent → ';
    if (row.status === 'running') return prefix + '▶ ' + clip(row.name, columns - width(prefix) - 2);
    return prefix + clip(row.name, columns - width(prefix) - row.statusLabel.length - 3) + ' · ' + row.statusLabel;
  });
  return ['Main Claude', ...lines].join('\n');
}

export { renderFlowchart };
