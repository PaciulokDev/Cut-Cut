import { test, eq } from "./runner.js";
import { createHistory } from "../../src/audio/history.js";

test("historia: cofanie i ponawianie", () => {
  const h = createHistory(100);
  h.push("A"); // stan przed zmianą 1
  h.push("B");
  h.push("C");
  eq([h.canUndo, h.canRedo, h.length], [true, false, 3]);
  eq(h.undo("D"), "C"); // bieżący stan D trafia do przyszłości
  eq(h.undo("C"), "B");
  eq(h.redo("B"), "C");
  eq([h.canUndo, h.canRedo, h.length], [true, true, 2]);
});

test("historia: nowa zmiana czyści przyszłość", () => {
  const h = createHistory(100);
  h.push(1);
  h.push(2);
  h.undo(3);
  h.push(9);
  eq(h.canRedo, false);
  eq(h.redo(0), null);
  eq(h.undo(10), 9);
});

test("historia: limit kroków", () => {
  const h = createHistory(100);
  for (let i = 0; i < 130; i++) h.push(i);
  eq(h.length, 100);
  let last = null;
  while (h.canUndo) last = h.undo("x");
  eq(last, 30);
});

test("historia: pusta", () => {
  const h = createHistory(5);
  eq(h.undo("x"), null);
  eq([h.canUndo, h.canRedo], [false, false]);
});
