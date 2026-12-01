// Tiny zero-dependency test harness. Tests are serialized: each test() call
// chains onto the previous one so async tests cannot interleave and pollute
// shared in-process state (the GPU object registry is global by design).
let passed = 0;
let failed = 0;
const failures = [];
let chain = Promise.resolve();

export function test(name, fn) {
  chain = chain.then(async () => {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed += 1;
      failures.push({ name, err });
      console.log(`  ✗ ${name}`);
      console.log(`      ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n      ') : err}`);
    }
  });
  return chain;
}

export function assert(condition, message) {
  if (!condition) throw new Error(message || 'assertion failed');
}

export function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || 'not equal'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertDeepEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message || 'not deep equal'}: expected ${e}, got ${a}`);
}

export async function assertRejects(promiseOrFn, predicate, message) {
  let thrown;
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (err) {
    thrown = err;
  }
  assert(thrown !== undefined, message || 'expected promise to reject');
  if (predicate) assert(predicate(thrown), `${message || 'rejection predicate failed'}: ${thrown}`);
  return thrown;
}

export async function summary() {
  await chain;
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}
