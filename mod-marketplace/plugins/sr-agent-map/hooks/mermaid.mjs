import { renderFlowchart } from '../vendor/flowchart.mjs';

// Labels are plain text. Restrict syntax before placing user-authored names in Mermaid.
function label(text) {
  return text.replace(/[^\p{L}\p{N}\p{M} .,:_+()/-]/gu, ' ').replace(/\s+/g, ' ').trim();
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

// Bound terminal layout cost; text and Mermaid export retain the complete observed map.
export function paneChart(rows) {
  const active = rows.filter(row => ['running', 'waiting', 'pending'].includes(row.status));
  const selected = new Set([...active.slice(-8), ...rows.slice(-8)]);
  const visible = rows.filter(row => selected.has(row)).slice(-14);
  const source = mermaid(visible);
  return { source, visible, omitted: rows.length - visible.length };
}

// A wide rendered chart wraps its arrows in a narrow terminal dock. Draw one
// directed edge per line there; the full export always keeps the original graph.
export function fitChart(chart, columns) {
  const drawing = renderFlowchart(chart.source);
  const width = text => [...text].reduce((n, char) => n + (char.codePointAt(0) > 0x2fff ? 2 : 1), 0);
  if (drawing.split('\n').every(line => width(line.trimEnd()) <= columns)) {
    return drawing.split('\n').map(line => line.trimEnd()).join('\n');
  }
  const byId = new Map(chart.visible.map(row => [row.id, row]));
  const clip = (text, limit) => {
    if (width(text) <= limit) return text;
    let out = '';
    for (const char of text) {
      if (width(out + char) >= limit) break;
      out += char;
    }
    return out + '…';
  };
  return chart.visible.map(row => {
    const parent = byId.get(row.parentId)?.name ?? (row.parentId ? 'Unseen parent' : 'Main Claude');
    const left = clip(parent, Math.max(5, Math.floor(columns / 3)));
    return left + ' → ' + clip(row.name, Math.max(5, columns - width(left) - row.statusLabel.length - 6)) + ' · ' + row.statusLabel;
  }).join('\n') || 'Main Claude';
}

export { renderFlowchart };
