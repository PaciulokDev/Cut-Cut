// Minimalny runner testów interfejsu – uruchamiany w headless Edge przez run.ps1.

const tests = [];

/** Rejestruje test. `fn` może być asynchroniczna. */
export function test(name, fn) {
  tests.push({ name, fn });
}

function show(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Równość głęboka (przez JSON). */
export function eq(actual, expected, msg = "") {
  const a = show(actual), e = show(expected);
  if (a !== e) throw new Error(`${msg ? msg + ": " : ""}oczekiwano ${e}, jest ${a}`);
}

/** Liczba w tolerancji. */
export function near(actual, expected, tol, msg = "") {
  if (!(Math.abs(actual - expected) <= tol)) {
    throw new Error(`${msg ? msg + ": " : ""}oczekiwano ${expected} ±${tol}, jest ${actual}`);
  }
}

export function ok(cond, msg = "warunek niespełniony") {
  if (!cond) throw new Error(msg);
}

/** Uruchamia zarejestrowane testy po kolei. Zwraca linie wyniku. */
export async function run() {
  const lines = [];
  let pass = 0, fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      lines.push(`PASS ${t.name}`);
    } catch (err) {
      fail++;
      lines.push(`FAIL ${t.name}: ${err?.message ?? err}`);
    }
  }
  tests.length = 0;
  lines.push(`DONE pass=${pass} fail=${fail}`);
  return lines;
}
