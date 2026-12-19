import type { DevtoolsNode } from './protocol.js';

type Issue = { id: number; code: string; severity: 'error' | 'warning'; suggestion: string };
export function issues(nodes: Map<number, DevtoolsNode>, accessibility = false) {
  const result: Issue[] = [];
  for (const node of nodes.values()) {
    if (node.tag === 'Component' || node.tag === 'Page') continue;
    const add = (code: string, suggestion: string, severity: Issue['severity'] = 'warning') =>
      result.push({ id: node.id, code, severity, suggestion });
    const { x, y, width, height } = node.rect;
    const p = node.props;
    const interactive =
      ['Button', 'TextInput'].includes(node.tag) || p.accessibilityRole === 'button' || p.onClick;
    if (accessibility) {
      if (interactive && !p.accessibilityLabel && !node.text && !p.text && !p.title && !p.accessibilityHidden)
        add('MISSING_LABEL', 'Check the accessible name and child text.');
      continue;
    }
    if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) {
      add('INVALID_FRAME', 'Check layout constraints and measurements.', 'error');
      continue;
    }
    if (p.opacity === 0 || node.styles?.opacity === '0') continue;
    if (!width || !height) {
      if (interactive || node.text || p.text) add('ZERO_SIZE', 'Check parent dimensions and flex shrink.');
      continue;
    }
    if (interactive && Math.min(width, height) < 44)
      add('SMALL_TARGET', 'Check touch insets or provide a 44-unit target.');
    if (
      p.numberOfLines &&
      node.tag === 'Text' &&
      String(p.text ?? node.text ?? '').split('\n').length > Number(p.numberOfLines)
    )
      add('TEXT_CLIPPED', 'Check explicit line breaks and numberOfLines.');
    let parent = nodes.get(node.parentId);
    const seen = new Set<number>();
    while (parent?.tag === 'Component' && !seen.has(parent.id)) {
      seen.add(parent.id);
      parent = nodes.get(parent.parentId);
    }
    if (
      !parent ||
      parent.tag === 'ScrollView' ||
      parent.styles?.overflow === 'hidden' ||
      parent.props.clipToBounds ||
      ['translateX', 'translateY', 'rotate', 'scaleX', 'scaleY', 'animation'].some(
        (k) => k in p || k in (node.styles ?? {}),
      )
    )
      continue;
    const b = parent.rect;
    if (x < b.x - 1 || y < b.y - 1 || x + width > b.x + b.width + 1 || y + height > b.y + b.height + 1)
      add('OVERFLOW', 'Check parent padding and intentional overflow.');
    if (interactive && parent.children.includes(node.id)) {
      for (const id of parent.children.slice(parent.children.indexOf(node.id) + 1)) {
        const above = nodes.get(id),
          r = above?.rect;
        if (
          r &&
          above?.props.backgroundColor &&
          above.props.opacity !== 0 &&
          r.x <= x &&
          r.y <= y &&
          r.x + r.width >= x + width &&
          r.y + r.height >= y + height
        ) {
          add('POSSIBLE_OCCLUSION', 'Check sibling ' + id + ' and stacking order.');
          break;
        }
      }
    }
  }
  return result;
}
export function compareFrames(before: Map<number, DevtoolsNode>, after: Map<number, DevtoolsNode>) {
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const key = (n: DevtoolsNode) => n.testId ?? n.props.testID;
  const recreated = added.filter(
    (id) => key(after.get(id)!) && removed.some((old) => key(before.get(old)!) === key(after.get(id)!)),
  );
  const changed = [...after.values()].flatMap((n) => {
    const old = before.get(n.id);
    return old && JSON.stringify(old.rect) !== JSON.stringify(n.rect)
      ? [{ id: n.id, before: old.rect, after: n.rect }]
      : [];
  });
  return { added, removed, recreated, changed };
}
