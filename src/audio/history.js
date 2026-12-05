// Historia zmian (Ctrl+Z / Ctrl+Y) jednego elementu biblioteki.
// push(stan sprzed zmiany); undo(bieżący) → stan do przywrócenia; redo(bieżący) → stan ponowiony.

export function createHistory(limit = 100) {
  const past = [], future = [];
  return {
    push(snap) {
      past.push(snap);
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    undo(current) {
      if (!past.length) return null;
      future.push(current);
      return past.pop();
    },
    redo(current) {
      if (!future.length) return null;
      past.push(current);
      return future.pop();
    },
    get length() { return past.length; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
  };
}
