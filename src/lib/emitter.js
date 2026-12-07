// SPDX-License-Identifier: GPL-3.0-only
// Minimal event emitter. A failing listener is logged and never breaks the others.

export class Emitter {
  #handlers = new Map();

  on(type, fn) {
    let set = this.#handlers.get(type);
    if (!set) this.#handlers.set(type, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(type, data) {
    const set = this.#handlers.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(data);
      } catch (e) {
        console.error(`listener for "${type}" failed`, e);
      }
    }
  }
}
