// Sprawdza sam runner: asercje i testy asynchroniczne.
import { test, eq, near, ok } from "./runner.js";

test("runner: eq i near", () => {
  eq({ a: [1, 2] }, { a: [1, 2] });
  near(0.1 + 0.2, 0.3, 1e-9);
  ok(true);
});

test("runner: test asynchroniczny", async () => {
  const v = await new Promise((r) => setTimeout(() => r(42), 50));
  eq(v, 42);
});

test("runner: eq zgłasza różnicę", () => {
  let thrown = false;
  try { eq(1, 2); } catch { thrown = true; }
  ok(thrown, "eq(1, 2) powinno rzucić wyjątek");
});
