// Tiling layout as a binary tree. Pure functions: each returns a new tree.
// leaf: { id, cmd, linked } · split: { dir: 'row' | 'col', ratio, a, b }
let n = 0;
export const leaf = (cmd, linked = true) => ({ id: `p${Date.now().toString(36)}${(n++).toString(36)}`, cmd, linked });
export const split = (dir, ratio, a, b) => ({ dir, ratio, a, b });
export const isLeaf = (t) => !!t && !t.dir;
export const leaves = (t) => (!t ? [] : isLeaf(t) ? [t] : [...leaves(t.a), ...leaves(t.b)]);
export const find = (t, id) => leaves(t).find((l) => l.id === id) ?? null;
export const patch = (t, id, p) =>
  isLeaf(t) ? (t.id === id ? { ...t, ...p } : t) : { ...t, a: patch(t.a, id, p), b: patch(t.b, id, p) };
export const splitAt = (t, id, dir, fresh, ratio = 0.5) =>
  !t
    ? fresh
    : isLeaf(t)
      ? t.id === id
        ? split(dir, ratio, t, fresh)
        : t
      : { ...t, a: splitAt(t.a, id, dir, fresh, ratio), b: splitAt(t.b, id, dir, fresh, ratio) };
export function remove(t, id) {
  if (!t) return null;
  if (isLeaf(t)) return t.id === id ? null : t;
  const a = remove(t.a, id),
    b = remove(t.b, id);
  return a && b ? { ...t, a, b } : (a ?? b);
}
export const swap = (t, x, y) => {
  const X = find(t, x),
    Y = find(t, y);
  const go = (k) => (isLeaf(k) ? (k.id === x ? Y : k.id === y ? X : k) : { ...k, a: go(k.a), b: go(k.b) });
  return X && Y ? go(t) : t;
};
/** Is this a layout we could have saved? Storage can hold anything. */
export function valid(t) {
  const ids = new Set(),
    ok = (k, d) =>
      !!k &&
      typeof k === 'object' &&
      d < 14 &&
      (k.dir
        ? (k.dir === 'row' || k.dir === 'col') && k.ratio > 0.05 && k.ratio < 0.95 && ok(k.a, d + 1) && ok(k.b, d + 1)
        : typeof k.id === 'string' && typeof k.cmd === 'string' && !ids.has(k.id) && !!ids.add(k.id));
  return ok(t, 0);
}
/** Fractions of the workspace: { panels: Map(id -> {x,y,w,h}), bars: [{ path, dir, x, y, w, h, box }] } */
export function rects(t) {
  const panels = new Map(),
    bars = [];
  (function go(k, x, y, w, h, path) {
    if (!k) return;
    if (isLeaf(k)) {
      panels.set(k.id, { x, y, w, h });
      return;
    }
    const row = k.dir === 'row',
      w1 = row ? w * k.ratio : w,
      h1 = row ? h : h * k.ratio;
    go(k.a, x, y, w1, h1, `${path}a`);
    go(k.b, row ? x + w1 : x, row ? y : y + h1, row ? w - w1 : w, row ? h : h - h1, `${path}b`);
    bars.push({
      path,
      dir: k.dir,
      x: row ? x + w1 : x,
      y: row ? y : y + h1,
      w: row ? 0 : w,
      h: row ? h : 0,
      box: { x, y, w, h },
    });
  })(t, 0, 0, 1, 1, '');
  return { panels, bars };
}
export const setRatio = (t, path, r) =>
  !path
    ? { ...t, ratio: Math.max(0.12, Math.min(0.88, r)) }
    : { ...t, [path[0]]: setRatio(t[path[0]], path.slice(1), r) };
/** The panel you land on when moving left/right/up/down from id */
export function neighbor(t, id, way) {
  const { panels } = rects(t),
    p = panels.get(id);
  if (!p) return null;
  const cx = p.x + p.w / 2,
    cy = p.y + p.h / 2,
    E = 1e-6;
  let best = null,
    score = Infinity;
  for (const [k, q] of panels) {
    if (k === id) continue;
    const qx = q.x + q.w / 2,
      qy = q.y + q.h / 2;
    const ok = {
      left: q.x + q.w <= p.x + E,
      right: q.x >= p.x + p.w - E,
      up: q.y + q.h <= p.y + E,
      down: q.y >= p.y + p.h - E,
    }[way];
    if (!ok) continue;
    const along = way === 'left' || way === 'right' ? Math.abs(qx - cx) : Math.abs(qy - cy),
      across = way === 'left' || way === 'right' ? Math.abs(qy - cy) : Math.abs(qx - cx),
      sc = along + across * 2;
    if (sc < score) {
      score = sc;
      best = k;
    }
  }
  return best;
}
