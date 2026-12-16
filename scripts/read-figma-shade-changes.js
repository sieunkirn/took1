// Run with the Figma Plugin API in the catalog file. The resulting changes array
// is the input to npm run import:shades -- --figma changes.json [--apply].
export async function readFigmaShadeChanges(figma, boardId = '3742:350') {
  const board = await figma.getNodeByIdAsync(boardId);
  const namespace = 'took.shades';
  if (board?.type !== 'FRAME' || board.getSharedPluginData(namespace, 'took-board') !== '3686:667') {
    throw new Error('TOOK shade review board not found');
  }

  const seen = new Set();
  const changes = [];
  const invalid = [];
  const chipIds = {};
  for (const node of board.findAllWithCriteria({ types: ['ELLIPSE'] })) {
    const id = node.getSharedPluginData(namespace, 'took-shade-id');
    if (!id) continue;
    if (seen.has(id)) throw new Error(`Duplicate Figma shade ID: ${id}`);
    seen.add(id);

    const before = node.getSharedPluginData(namespace, 'took-original-hex');
    const fills = Array.isArray(node.fills) ? node.fills.filter((fill) => fill.visible !== false) : [];
    const fill = fills[0];
    if (!/^#[0-9A-F]{6}$/.test(before) || fills.length !== 1 || fill?.type !== 'SOLID' || (fill.opacity ?? 1) !== 1) {
      invalid.push(id);
      continue;
    }

    const { r, g, b } = fill.color;
    const after = '#' + [r, g, b].map((value) => Math.round(value * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
    if (after !== before) changes.push({ id, before, after });
    if (after !== before) chipIds[id] = node.id;
  }
  return { count: seen.size, changes, invalid, chipIds };
}
