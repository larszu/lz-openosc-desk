// node:assert/strict that counts every call: a suite's "N checks passed" is what ran, never a hand-kept number.
import nodeAssert from 'node:assert/strict';

let checks = 0;
const counted = <F extends (...a: never[]) => unknown>(f: F) => ((...a: Parameters<F>) => { checks++; return f(...a); }) as F;
export const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  apply: (f, _, a: Parameters<typeof nodeAssert>) => { checks++; return f(...a); },
  get: (o, k) => { const v = Reflect.get(o, k); return typeof v === 'function' && k !== 'AssertionError' ? counted(v) : v; },
});

export const near = (got: number, want: number, tol: number, what: string) =>
  assert.ok(Math.abs(got - want) <= tol, `${what}: got ${got}, want ${want} ± ${tol}`);

export const passed = (name: string) => console.log(`${name}: ${checks} checks passed`);
