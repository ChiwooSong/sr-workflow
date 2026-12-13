// Use the flowchart-only pipeline from the pinned beautiful-mermaid release.
import { parseMermaid } from '../node_modules/beautiful-mermaid/src/parser.ts';
import { convertToAsciiGraph } from '../node_modules/beautiful-mermaid/src/ascii/converter.ts';
import { createMapping } from '../node_modules/beautiful-mermaid/src/ascii/grid.ts';
import { drawGraph } from '../node_modules/beautiful-mermaid/src/ascii/draw.ts';
import { canvasToString } from '../node_modules/beautiful-mermaid/src/ascii/canvas.ts';

export function renderFlowchart(source) {
  const graph = convertToAsciiGraph(parseMermaid(source), {
    graphDirection: 'TD', paddingX: 2, paddingY: 2, boxBorderPadding: 0, useAscii: false,
  });
  createMapping(graph);
  drawGraph(graph);
  return canvasToString(graph.canvas);
}
