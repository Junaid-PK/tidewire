const P = 'tidewire:';
const mem = new Map();
export const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem(P + k);
      return v == null ? (mem.has(k) ? mem.get(k) : d) : JSON.parse(v);
    } catch {
      return mem.has(k) ? mem.get(k) : d;
    }
  },
  set(k, v) {
    mem.set(k, v);
    try {
      localStorage.setItem(P + k, JSON.stringify(v));
    } catch {
      /* private mode or full: memory still works */
    }
    window.dispatchEvent(new CustomEvent('tidewire:store', { detail: { key: k } }));
  },
  /** Forget everything stored under a prefix, such as a closed panel's settings */
  prune(prefix) {
    for (const k of mem.keys()) if (k.startsWith(prefix)) mem.delete(k);
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(P + prefix)) localStorage.removeItem(k);
    } catch {
      /* storage blocked */
    }
  },
  del(k) {
    mem.delete(k);
    try {
      localStorage.removeItem(P + k);
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent('tidewire:store', { detail: { key: k } }));
  },
};
