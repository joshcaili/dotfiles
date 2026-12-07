const line = value => String(value ?? "").replace(/\s+/g, " ").trim();

// Layered, orthogonal node-link diagrams. Each node is drawn once, including
// shared children. Back edges use outside rails rather than duplicating nodes.
function formatGraphPlaintext(nodes = [], edges = []) {
  if (!nodes.length) return "(empty graph)";
  const sorted = nodes.map(node => ({ node, name: line(node.name) || "Unnamed node" }))
    .sort((a, b) => a.name.localeCompare(b.name) || String(a.node.id).localeCompare(String(b.node.id)));
  const items = sorted.map((item, index) => ({ ...item, number: index + 1, out: [], neighbors: [] }));
  const byId = new Map(items.map(item => [String(item.node.id), item]));
  const links = edges.map(edge => ({ source: byId.get(String(edge.source?.id ?? edge.source)),
    target: byId.get(String(edge.target?.id ?? edge.target)), relation: line(edge.relationType) || "parentof" }))
    .filter(edge => edge.source && edge.target);
  for (const edge of links) {
    edge.source.out.push(edge);
    edge.source.neighbors.push(edge.target); edge.target.neighbors.push(edge.source);
  }
  const seen = new Set(), diagrams = [];
  for (const root of items) {
    if (seen.has(root)) continue;
    const component = [root]; seen.add(root);
    for (let i = 0; i < component.length; i++) for (const next of component[i].neighbors) {
      if (!seen.has(next)) { seen.add(next); component.push(next); }
    }
    component.sort((a, b) => a.number - b.number);
    diagrams.push(drawComponent(component, links.filter(edge => component.includes(edge.source))));
  }
  const details = items.map(({ node, number }) => {
    const labels = [...new Set((node.labels || []).map(line).filter(Boolean))].sort();
    if (line(node.preset)) labels.push(`preset: ${line(node.preset)}`);
    return labels.length ? `[${number}] ${labels.join("; ")}` : "";
  }).filter(Boolean);
  const relationNames = [...new Set(links.map(edge => edge.relation))];
  return diagrams.join("\n\n") + (links.length ? `\n\nArrows: ${relationNames.join(", ")}. ╳ marks a crossing, not a junction.` : "")
    + (details.length ? `\n\nNode details\n${details.join("\n")}` : "");
}

function drawComponent(items, edges) {
  // Iterative DFS identifies feedback edges, then topological ranks place the
  // remaining hierarchy from parents above to children below.
  const state = new Map(), feedback = new Set();
  for (const root of items) {
    if (state.has(root)) continue;
    state.set(root, 1);
    const stack = [{ node: root, index: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1], edge = frame.node.out[frame.index++];
      if (!edge) { state.set(frame.node, 2); stack.pop(); continue; }
      if (state.get(edge.target) === 1) feedback.add(edge);
      else if (!state.has(edge.target)) { state.set(edge.target, 1); stack.push({ node: edge.target, index: 0 }); }
    }
  }
  const indegree = new Map(items.map(item => [item, 0])), rank = new Map(items.map(item => [item, 0]));
  for (const edge of edges) if (!feedback.has(edge)) indegree.set(edge.target, indegree.get(edge.target) + 1);
  const queue = items.filter(item => !indegree.get(item));
  for (let i = 0; i < queue.length; i++) for (const edge of queue[i].out) {
    if (feedback.has(edge)) continue;
    rank.set(edge.target, Math.max(rank.get(edge.target), rank.get(edge.source) + 1));
    indegree.set(edge.target, indegree.get(edge.target) - 1);
    if (!indegree.get(edge.target)) queue.push(edge.target);
  }
  const layers = [];
  for (const item of items) {
    const level = rank.get(item);
    (layers[level] ||= []).push(item);
    item.text = `[${item.number}] ${item.name}`;
  }
  for (let level = 1; level < layers.length; level++) {
    const parentOrder = new Map(layers[level - 1].map((item, index) => [item, index]));
    const order = item => {
      const parents = edges.filter(edge => edge.target === item && parentOrder.has(edge.source)).map(edge => parentOrder.get(edge.source));
      return parents.length ? parents.reduce((sum, value) => sum + value, 0) / parents.length : Infinity;
    };
    layers[level].sort((a, b) => order(a) - order(b) || a.number - b.number);
  }
  const widths = layers.map(layer => layer.reduce((sum, item) => sum + item.text.length, 0) + (layer.length - 1) * 6);
  const width = Math.max(...widths), grid = [], positions = new Map();
  let y = 2;
  const crossing = (x, row, char) => {
    const cells = grid[row] ||= [];
    const old = cells[x];
    cells[x] = !old || old === char ? char : old === '╳' ? old : '╳';
  };
  const vertical = (x, from, to) => { for (let row = Math.min(from, to); row <= Math.max(from, to); row++) crossing(x, row, '│'); };
  const horizontal = (from, to, row) => { for (let x = Math.min(from, to); x <= Math.max(from, to); x++) crossing(x, row, '─'); };
  for (let level = 0; level < layers.length; level++) {
    let x = Math.floor((width - widths[level]) / 2);
    for (const item of layers[level]) {
      positions.set(item, { x: x + Math.floor(item.text.length / 2), y });
      const cells = grid[y] ||= [];
      for (let i = 0; i < item.text.length; i++) cells[x + i] = item.text[i];
      x += item.text.length + 6;
    }
    // One routing row per outgoing parent keeps unrelated branches separate.
    y += Math.max(5, layers[level].filter(item => item.out.length).length * 2 + 4);
  }
  let rail = width + 3;
  for (let level = 0; level < layers.length; level++) {
    let lane = positions.get(layers[level][0]).y + 2;
    for (const source of layers[level]) {
      const start = positions.get(source);
      const direct = source.out.filter(edge => !feedback.has(edge) && rank.get(edge.target) === level + 1);
      if (direct.length) {
        const incomingTrunks = new Set(direct.map(edge => positions.get(edge.target).x).filter(x => grid[lane]?.[x] === '│'));
        vertical(start.x, start.y + 1, lane);
        for (const edge of direct) {
          const end = positions.get(edge.target);
          horizontal(start.x, end.x, lane);
          vertical(end.x, lane + 1, end.y - 2);
          (grid[end.y - 1] ||= [])[end.x] = '▼';
        }
        const xs = [start.x, ...direct.map(edge => positions.get(edge.target).x)];
        const left = Math.min(...xs), right = Math.max(...xs);
        const cells = grid[lane];
        for (const x of new Set(xs)) {
          const up = x === start.x || incomingTrunks.has(x), down = direct.some(edge => positions.get(edge.target).x === x);
          const char = left === right ? '│' : x === left ? (up && down ? '├' : up ? '└' : '┌')
            : x === right ? (up && down ? '┤' : up ? '┘' : '┐') : (up && down ? '┼' : up ? '┴' : '┬');
          cells[x] = char;
        }
      }
      for (const edge of source.out.filter(edge => !direct.includes(edge))) {
        const end = positions.get(edge.target), column = rail; rail += 3;
        const targetLane = end.y - 2;
        vertical(start.x, start.y + 1, lane);
        horizontal(start.x, column, lane);
        vertical(column, lane, targetLane);
        horizontal(end.x, column, targetLane);
        (grid[end.y - 1] ||= [])[end.x] = '▼';
        grid[lane][column] = lane < targetLane ? '┐' : '┘';
        grid[targetLane][column] = lane < targetLane ? '┘' : '┐';
      }
      if (source.out.length) lane += 2;
    }
  }
  // Shared/parallel connections are summarized only when arrows would overlap.
  const counts = new Map();
  for (const edge of edges) {
    const key = `${edge.source.number} → ${edge.target.number}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const parallel = [...counts].filter(([, count]) => count > 1).map(([key, count]) => `${key}: ${count} parallel relations`);
  return grid.map(row => row ? Array.from({ length: row.length }, (_, x) => row[x] || ' ').join('').trimEnd() : '').join('\n').trimEnd().replace(/^\n+/, '')
    + (parallel.length ? `\n${parallel.join('\n')}` : '');
}

module.exports = { formatGraphPlaintext };
