import { vi, type Mock } from "vitest";
import { proxy, computed, effect, immediateEffect, shallowEqual, signal } from "../src";
import { PluginManager } from "../src/plugin_manager";
import {
  atomSymbol,
  ComputationAtom,
  ComputationState,
  createComputation,
  onReadAtom,
  disposeComputation,
  removeSources,
  ReactiveValue,
  ReadonlyReactiveValue,
  setComputation,
  updateComputation,
  observersOf,
  sourcesOf,
} from "../src/computations";
import { captureUnhandledRejections, expectSpy, spyEffect, waitScheduler } from "./helpers";

export type SpyComputed<T> = ReactiveValue<T> & { spy: Mock };
export function spyComputed<T>(fn: () => T): SpyComputed<T> {
  const spy = vi.fn(fn);
  const d = computed(spy) as SpyComputed<T>;
  d.spy = spy;
  return d;
}

test("computed returns correct initial value", () => {
  const state = proxy({ a: 1, b: 2 });
  const d = computed(() => state.a + state.b);
  expect(d()).toBe(3);
});

test("computed should not run until being called", () => {
  const state = proxy({ a: 1 });
  const d = spyComputed(() => state.a + 100);
  expect(d.spy).not.toHaveBeenCalled();
  expect(d()).toBe(101);
  expect(d.spy).toHaveBeenCalledTimes(1);
});

test("computed updates when dependencies change", async () => {
  const state = proxy({ a: 1, b: 2 });

  const d = spyComputed(() => state.a * state.b);
  const e = spyEffect(() => d());
  e();

  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 2 });
  state.a = 3;
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 2, { result: 6 });
  state.b = 4;
  await waitScheduler();
  expectSpy(e.spy, 3);
  expectSpy(d.spy, 3, { result: 12 });
});

test("computed should not update even if the effect updates", async () => {
  const state = proxy({ a: 1, b: 2 });
  const d = spyComputed(() => state.a);
  const e = spyEffect(() => state.b + d());
  e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 1 });
  state.b = 3;
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 1, { result: 1 });
});

test("computed does not update when unrelated property changes, but updates when dependencies change", async () => {
  const state = proxy({ a: 1, b: 2, c: 3 });
  const d = spyComputed(() => state.a + state.b);
  const e = spyEffect(() => d());
  e();

  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 3 });

  state.c = 10;
  await waitScheduler();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 3 });
});

test("computed does not notify when value is unchanged", async () => {
  const state = proxy({ a: 1, b: 2 });
  const d = spyComputed(() => state.a + state.b);
  const e = spyEffect(() => d());
  e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 3 });
  state.a = 1;
  state.b = 2;
  await waitScheduler();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 3 });
});

test("multiple deriveds can depend on same state", async () => {
  const state = proxy({ a: 1, b: 2 });
  const d1 = spyComputed(() => state.a + state.b);
  const d2 = spyComputed(() => state.a * state.b);
  const e1 = spyEffect(() => d1());
  const e2 = spyEffect(() => d2());
  e1();
  e2();
  expectSpy(e1.spy, 1);
  expectSpy(d1.spy, 1, { result: 3 });
  expectSpy(e2.spy, 1);
  expectSpy(d2.spy, 1, { result: 2 });
  state.a = 3;
  await waitScheduler();
  expectSpy(e1.spy, 2);
  expectSpy(d1.spy, 2, { result: 5 });
  expectSpy(e2.spy, 2);
  expectSpy(d2.spy, 2, { result: 6 });
});

test("computed can depend on arrays", async () => {
  const state = proxy({ arr: [1, 2, 3] });
  const d = spyComputed(() => state.arr.reduce((a, b) => a + b, 0));
  const e = spyEffect(() => d());
  e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 6 });
  state.arr.push(4);
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 2, { result: 10 });
  state.arr[0] = 10;
  await waitScheduler();
  expectSpy(e.spy, 3);
  expectSpy(d.spy, 3, { result: 19 });
});

test("computed can depend on nested proxys", async () => {
  const state = proxy({ nested: { a: 1 } });
  const d = spyComputed(() => state.nested.a * 2);
  const e = spyEffect(() => d());
  e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 2 });
  state.nested.a = 5;
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 2, { result: 10 });
});

test("computed can be called multiple times and returns same value if unchanged", async () => {
  const state = proxy({ a: 1, b: 2 });

  const d = spyComputed(() => state.a + state.b);
  expect(d.spy).not.toHaveBeenCalled();
  expect(d()).toBe(3);
  expectSpy(d.spy, 1, { result: 3 });
  expect(d()).toBe(3);
  expectSpy(d.spy, 1, { result: 3 });
  state.a = 2;
  await waitScheduler();
  expectSpy(d.spy, 1, { result: 3 });
  expect(d()).toBe(4);
  expectSpy(d.spy, 2, { result: 4 });
  expect(d()).toBe(4);
  expectSpy(d.spy, 2, { result: 4 });
});

test("computed should not subscribe to change if no effect is using it", async () => {
  const state = proxy({ a: 1, b: 10 });
  const d = spyComputed(() => state.a);
  expect(d.spy).not.toHaveBeenCalled();
  const e = spyEffect(() => {
    d();
  });
  const unsubscribe = e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 1 });
  state.a = 2;
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 2, { result: 2 });
  unsubscribe();
  state.a = 3;
  await waitScheduler();
  expectSpy(e.spy, 2);
  expectSpy(d.spy, 2, { result: 2 });
});

test("computed should not be recomputed when called from effect if none of its source changed", async () => {
  const state = proxy({ a: 1 });
  const d = spyComputed(() => state.a * 0);
  expect(d.spy).not.toHaveBeenCalled();
  const e = spyEffect(() => {
    d();
  });
  e();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 1, { result: 0 });
  state.a = 2;
  await waitScheduler();
  expectSpy(e.spy, 1);
  expectSpy(d.spy, 2, { result: 0 });
});

describe("throwing compute", () => {
  test("currentComputation is restored after a thrown compute()", () => {
    class TestError extends Error {
      override name = "TestError";
    }
    const broken = computed(() => {
      throw new TestError("compute failed");
    });
    const brokenAtom = (broken as any)[atomSymbol] as ComputationAtom;

    expect(() => broken()).toThrow(TestError);
    expect(sourcesOf(brokenAtom).length).toBe(0);

    const witness = signal(42);
    witness();
    const witnessAtom = (witness as any)[atomSymbol] as ComputationAtom;
    expect(observersOf(witnessAtom).length).toBe(0);
    expect(sourcesOf(brokenAtom).length).toBe(0);
  });

  test("a reader that caught the error runs again once the getter recovers", async () => {
    const s = signal(-1);
    const c = computed(() => {
      if (s() < 0) {
        throw new Error("negative");
      }
      return s();
    });
    const seen: unknown[] = [];
    effect(() => {
      try {
        seen.push(c());
      } catch {
        seen.push("error");
      }
    });
    s.set(5);
    await waitScheduler();
    expect(seen).toEqual(["error", 5]);
  });

  test("the error is kept until a source changes, and going in and out of it notifies", async () => {
    const s = signal(1);
    let runs = 0;
    const c = computed(() => {
      runs++;
      if (s() < 0) {
        throw new Error("negative");
      }
      return s();
    });
    const seen: unknown[] = [];
    effect(() => {
      try {
        seen.push(c());
      } catch {
        seen.push("error");
      }
    });
    s.set(-1);
    await waitScheduler();
    expect(() => c()).toThrow("negative");
    expect(() => c()).toThrow("negative");
    expect(runs).toBe(2);
    s.set(3);
    await waitScheduler();
    s.set(4);
    await waitScheduler();
    expect(seen).toEqual([1, "error", 3, 4]);
  });
});

describe("unsubscription", () => {
  test("computed shoud unsubscribes from dependencies when effect is unsubscribed", async () => {
    function computedWithDerived<T>(fn: () => T): SpyComputed<T> & { atom: ComputationAtom } {
      const compute: any = spyComputed(fn);
      compute.atom = compute[atomSymbol];
      return compute;
    }

    const state = proxy({ a: 1, b: 2 });
    const d = computedWithDerived(() => state.a + state.b);
    const e = spyEffect(() => d());
    d();
    expect(observersOf(d.atom).length).toBe(0);
    const unsubscribe = e();
    expect(observersOf(d.atom).length).toBe(1);
    unsubscribe();
    expect(observersOf(d.atom).length).toBe(0);
  });
});

describe("disposeComputation", () => {
  test("disposing a signalComputation recursively cleans up derived computations from signal observers", () => {
    const selectedId = signal(0);
    const selectedIdAtom = (selectedId as any)[atomSymbol];

    const isSelected = computed(() => selectedId() === 42);
    const isSelectedAtom = (isSelected as any)[atomSymbol];

    const signalComp = createComputation(
      () => {
        return isSelected();
      },
      false,
      ComputationState.STALE
    );

    updateComputation(signalComp);

    expect(sourcesOf(signalComp).includes(isSelectedAtom)).toBe(true);
    expect(observersOf(isSelectedAtom).includes(signalComp)).toBe(true);
    expect(sourcesOf(isSelectedAtom).includes(selectedIdAtom)).toBe(true);
    expect(observersOf(selectedIdAtom).includes(isSelectedAtom)).toBe(true);

    disposeComputation(signalComp);

    expect(sourcesOf(signalComp).length).toBe(0);
    expect(observersOf(isSelectedAtom).includes(signalComp)).toBe(false);
    expect(observersOf(selectedIdAtom).includes(isSelectedAtom)).toBe(false);
  });

  test("disposing works after removeSources + re-render (simulating _render flow)", () => {
    const selectedId = signal(0);
    const selectedIdAtom = (selectedId as any)[atomSymbol];

    const isSelected = computed(() => selectedId() === 42);
    const isSelectedAtom = (isSelected as any)[atomSymbol];

    const signalComp = createComputation(
      () => {
        return isSelected();
      },
      false,
      ComputationState.EXECUTED
    );

    removeSources(signalComp);
    setComputation(signalComp);
    isSelected();
    setComputation(undefined);

    expect(sourcesOf(signalComp).includes(isSelectedAtom)).toBe(true);
    expect(observersOf(selectedIdAtom).includes(isSelectedAtom)).toBe(true);

    removeSources(signalComp);
    setComputation(signalComp);
    isSelected();
    setComputation(undefined);

    expect(sourcesOf(signalComp).includes(isSelectedAtom)).toBe(true);
    expect(observersOf(isSelectedAtom).includes(signalComp)).toBe(true);
    expect(observersOf(selectedIdAtom).includes(isSelectedAtom)).toBe(true);

    disposeComputation(signalComp);

    expect(sourcesOf(signalComp).length).toBe(0);
    expect(observersOf(isSelectedAtom).includes(signalComp)).toBe(false);
    expect(observersOf(selectedIdAtom).includes(isSelectedAtom)).toBe(false);
  });
});

describe("detach on write", () => {
  const atomOf = (r: any): ComputationAtom => r[atomSymbol];

  test("discarded computed unsubscribes from its source on next write", async () => {
    const store = signal(1);
    const storeAtom = atomOf(store);
    const d = spyComputed(() => store() * 2);
    expect(d()).toBe(2);
    expect(observersOf(storeAtom).length).toBe(1);

    store.set(2);
    await waitScheduler();
    expect(observersOf(storeAtom).length).toBe(0);
    expectSpy(d.spy, 1);
  });

  test("detached computed recomputes and resubscribes on next read", async () => {
    const store = signal(1);
    const storeAtom = atomOf(store);
    const d = spyComputed(() => store() * 2);
    d();
    store.set(2);
    await waitScheduler();
    expect(observersOf(storeAtom).length).toBe(0);

    expect(d()).toBe(4);
    expectSpy(d.spy, 2);
    expect(observersOf(storeAtom).length).toBe(1);

    store.set(3);
    await waitScheduler();
    expect(observersOf(storeAtom).length).toBe(0);
    expect(d()).toBe(6);
  });

  test("dead computed chain fully detaches in one flush", async () => {
    const store = signal(1);
    const storeAtom = atomOf(store);
    const a = computed(() => store() + 1);
    const b = computed(() => a() * 10);
    expect(b()).toBe(20);
    expect(observersOf(storeAtom).length).toBe(1);
    expect(observersOf(atomOf(a)).length).toBe(1);

    store.set(2);
    await waitScheduler();
    expect(observersOf(atomOf(a)).length).toBe(0);
    expect(observersOf(storeAtom).length).toBe(0);
  });

  test("computed observed by an effect stays subscribed", async () => {
    const store = signal(1);
    const storeAtom = atomOf(store);
    const d = computed(() => store() * 2);
    const e = spyEffect(() => d());
    const stop = e();

    store.set(2);
    await waitScheduler();
    expectSpy(e.spy, 2);
    expect(observersOf(storeAtom).length).toBe(1);
    stop();
  });

  test("computed re-observed before the flush is not disposed", async () => {
    const store = signal(1);
    const d = spyComputed(() => store() * 2);
    d();
    store.set(2);
    const e = spyEffect(() => d());
    const stop = e();
    await waitScheduler();
    expect(observersOf(atomOf(store)).length).toBe(1);

    store.set(3);
    await waitScheduler();
    expectSpy(e.spy, 2);
    expect(d()).toBe(6);
    stop();
  });

  test("effect that stops reading a computed detaches it at the flush", async () => {
    const cond = signal(true);
    const store = signal(1);
    const storeAtom = atomOf(store);
    const d = spyComputed(() => store() * 2);
    const e = spyEffect(() => (cond() ? d() : 0));
    const stop = e();
    expect(observersOf(storeAtom).length).toBe(1);

    cond.set(false);
    await waitScheduler();
    expect(observersOf(atomOf(d)).length).toBe(0);
    expect(observersOf(storeAtom).length).toBe(0);

    store.set(2);
    await waitScheduler();
    expectSpy(d.spy, 1);
    cond.set(true);
    await waitScheduler();
    expectSpy(d.spy, 2);
    expect(observersOf(storeAtom).length).toBe(1);
    stop();
  });

  test("a computed one reader stops reading and another reads in the same flush stays", async () => {
    const which = signal(true);
    const store = signal(1);
    const d = spyComputed(() => store() * 2);
    effect(() => (which() ? d() : 0));
    effect(() => (which() ? 0 : d()));
    which.set(false);
    await waitScheduler();
    expectSpy(d.spy, 1);
    expect(observersOf(atomOf(store)).length).toBe(1);
  });
});

describe("nested computed", () => {
  test("computed can depend on another computed", async () => {
    const state = proxy({ a: 1, b: 2 });
    const d1 = spyComputed(() => state.a + state.b);
    const d2 = spyComputed(() => d1() * 2);
    const e = spyEffect(() => d2());
    e();
    expectSpy(e.spy, 1);
    expectSpy(d1.spy, 1, { result: 3 });
    expectSpy(d2.spy, 1, { result: 6 });
    state.a = 3;
    await waitScheduler();
    expectSpy(e.spy, 2);
    expectSpy(d1.spy, 2, { result: 5 });
    expectSpy(d2.spy, 2, { result: 10 });
  });

  test("nested computed should not recompute if none of its sources changed", async () => {
    const state = proxy({ a: 1 });
    const d1 = spyComputed(() => state.a);
    const d2 = spyComputed(() => d1() * 0);
    const e = spyEffect(() => d2());
    e();
    expectSpy(e.spy, 1);
    expectSpy(d1.spy, 1, { result: 1 });
    expectSpy(d2.spy, 1, { result: 0 });
    state.a = 3;
    await waitScheduler();
    expectSpy(e.spy, 1);
    expectSpy(d1.spy, 2, { result: 3 });
    expectSpy(d2.spy, 2, { result: 0 });
  });

  test("recompute children if source changed", async () => {
    const state = proxy({ a: 1 });
    const d1 = spyComputed(() => state.a);
    const d2 = spyComputed(() => d1() + 1);
    const d3 = spyComputed(() => d1() + 2);
    const d4 = spyComputed(() => d2() + d3());
    const e = spyEffect(() => d4());
    e();
    expectSpy(e.spy, 1);
    expectSpy(d1.spy, 1, { result: 1 });
    expectSpy(d2.spy, 1, { result: 2 });
    expectSpy(d3.spy, 1, { result: 3 });
    expectSpy(d4.spy, 1, { result: 5 });
    state.a = 2;
    await waitScheduler();
    expectSpy(e.spy, 2);
    expectSpy(d1.spy, 2, { result: 2 });
    expectSpy(d2.spy, 2, { result: 3 });
    expectSpy(d3.spy, 2, { result: 4 });
    expectSpy(d4.spy, 2, { result: 7 });
  });
});

describe("writable computed", () => {
  test("set throws by default on a read-only computed", () => {
    const percentage = signal(0.5);
    const value = computed(() => percentage() * 100);
    expect(percentage()).toBe(0.5);
    expect(value()).toBe(50);

    // @ts-expect-error a computed without a `set` option is typed read-only
    expect(() => value.set(0.21)).toThrow(/read-only computed/);
    expect(percentage()).toBe(0.5);
    expect(value()).toBe(50);
  });

  test("create readonly signal", () => {
    const percentage = signal(0.5);
    const value = computed(percentage);
    expect(percentage()).toBe(0.5);
    expect(value()).toBe(0.5);

    // @ts-expect-error a computed without a `set` option is typed read-only
    expect(() => value.set(0.21)).toThrow(/read-only computed/);
    expect(percentage()).toBe(0.5);
    expect(value()).toBe(0.5);
  });

  test("update source from computed", () => {
    const percentage = signal(0.5);
    const value = computed(() => percentage() * 100, {
      set: (nextValue) => percentage.set(nextValue / 100),
    });
    expect(percentage()).toBe(0.5);
    expect(value()).toBe(50);

    percentage.set(0.21);
    expect(percentage()).toBe(0.21);
    expect(value()).toBe(21);
  });

  test("setter computes each time", () => {
    const steps: string[] = [];

    const percentage = signal(0.5);
    const value = computed(() => percentage() * 100, {
      set: (nextValue) => {
        steps.push("compute");
        percentage.set(nextValue / 100);
      },
    });

    value.set(21);
    value.set(21);
    value.set(21);
    expect(value()).toBe(21);
    expect(steps.splice(0)).toEqual(["compute", "compute", "compute"]);
  });

  test("updating computed triggers effect", async () => {
    const steps: number[] = [];

    const percentage = signal(0.5);
    const value = computed(() => percentage() * 100, {
      set: (nextValue) => percentage.set(nextValue / 100),
    });
    const effect = spyEffect(() => {
      steps.push(value());
    });
    const cleanupEffect = effect();
    expect(steps.splice(0)).toEqual([50]);

    value.set(25);
    await waitScheduler();
    expect(steps.splice(0)).toEqual([25]);

    cleanupEffect();
  });

  test("compute can read and write different types", () => {
    const value = signal(4);
    const binary = computed(() => value().toString(2), {
      set: (nextValue: string | number) => {
        if (typeof nextValue === "number") {
          value.set(nextValue);
        } else {
          value.set(parseInt(nextValue, 2));
        }
      },
    });
    expect(binary()).toBe("100");

    binary.set("110");
    expect(value()).toBe(6);

    binary.set(7);
    expect(value()).toBe(7);
  });
});

describe("equals option", () => {
  test("an equal recompute does not notify observers and keeps the previous value", async () => {
    const n = signal(1);
    const getter = vi.fn(() => [n() > 0 ? "pos" : "neg"]);
    const list = computed(getter, { equals: shallowEqual });

    const e = spyEffect(() => list()[0]);
    e();
    expectSpy(e.spy, 1, { result: "pos" });
    expect(getter).toHaveBeenCalledTimes(1);
    const before = list();

    n.set(2);
    await waitScheduler();
    expect(getter).toHaveBeenCalledTimes(2);
    expectSpy(e.spy, 1);
    expect(list()).toBe(before);

    n.set(-1);
    await waitScheduler();
    expect(getter).toHaveBeenCalledTimes(3);
    expectSpy(e.spy, 2, { result: "neg" });
  });

  test("equals cuts propagation through chained computeds", async () => {
    const n = signal(1);
    const c1 = computed(() => [n() > 0], { equals: shallowEqual });
    const c2Getter = vi.fn(() => c1()[0]);
    const c2 = computed(c2Getter);

    const e = spyEffect(() => c2());
    e();
    expectSpy(e.spy, 1, { result: true });
    expect(c2Getter).toHaveBeenCalledTimes(1);

    n.set(2);
    await waitScheduler();
    expect(c2Getter).toHaveBeenCalledTimes(1);
    expectSpy(e.spy, 1);

    n.set(-1);
    await waitScheduler();
    expect(c2Getter).toHaveBeenCalledTimes(2);
    expectSpy(e.spy, 2, { result: false });
  });

  test("equals: false propagates identical values", async () => {
    const n = signal(1);
    const c = computed(() => (n(), 42), { equals: false });

    const e = spyEffect(() => c());
    e();
    expectSpy(e.spy, 1, { result: 42 });

    n.set(2);
    await waitScheduler();
    expectSpy(e.spy, 2, { result: 42 });
  });

  test("a custom equals never receives the initial undefined", async () => {
    const n = signal(1);
    const equals = vi.fn((a: number, b: number) => a === b);
    const c = computed(() => n() * 10, { equals });

    expect(c()).toBe(10);
    expect(equals).not.toHaveBeenCalled();

    const e = spyEffect(() => c());
    e();
    n.set(2);
    await waitScheduler();
    expect(equals).toHaveBeenCalledTimes(1);
    expect(equals).toHaveBeenLastCalledWith(10, 20);
  });

  test("reads made by a custom equals are not tracked", async () => {
    const other = signal(1);
    const n = signal(1);
    const c = computed(() => n() * 10, { equals: (a, b) => (other(), Object.is(a, b)) });

    const e = spyEffect(() => c());
    e();
    expectSpy(e.spy, 1, { result: 10 });

    n.set(2);
    await waitScheduler();
    expectSpy(e.spy, 2, { result: 20 });

    other.set(5);
    await waitScheduler();
    expectSpy(e.spy, 2);
  });

  test("a throwing equals is the computed's error, and its readers keep tracking it", async () => {
    const record = signal<{ id: number } | null>({ id: 1 });
    const c = computed(() => record(), { equals: (a, b) => a!.id === b!.id });
    const seen: unknown[] = [];
    effect(() => {
      try {
        seen.push(c());
      } catch (error) {
        seen.push((error as Error).name);
      }
    });

    record.set(null);
    await waitScheduler();
    expect(seen).toEqual([{ id: 1 }, "TypeError"]);

    record.set({ id: 2 });
    await waitScheduler();
    expect(seen).toEqual([{ id: 1 }, "TypeError", { id: 2 }]);
  });
});

describe("detached", () => {
  test("a detached computed survives the scope it was created in", () => {
    const state = proxy({ value: 1 });
    const manager = new PluginManager({});
    const attached = manager.run(() => computed(() => state.value * 2));
    const detached = manager.run(() => computed(() => state.value * 2, { detached: true }));
    expect(attached()).toBe(2);
    expect(detached()).toBe(2);
    manager.destroy();
    state.value = 2;
    expect(detached()).toBe(4);
  });
});

describe("cycles", () => {
  test("a computed reading itself fails with a cycle error, after one run", () => {
    let runs = 0;
    const self: ReadonlyReactiveValue<number> = computed(
      () => {
        runs++;
        return runs > 50 ? 0 : self() + 1;
      },
      { name: "self" }
    );
    expect(() => self()).toThrow("Cycle detected: self reads its own value");
    expect(runs).toBe(1);
  });

  test("an unnamed computation reading itself is called a computation in the cycle error", () => {
    const self: ComputationAtom = createComputation(() => updateComputation(self), true);
    expect(() => updateComputation(self)).toThrow(
      "Cycle detected: a computation reads its own value"
    );
  });

  test("a computed that writes a source it read and then reads itself fails with a cycle error, after one run", () => {
    const s = signal(0);
    let runs = 0;
    const self: ReadonlyReactiveValue<number> = computed(
      () => {
        runs++;
        s();
        s.set(runs);
        return self();
      },
      { name: "self" }
    );
    expect(() => self()).toThrow("Cycle detected: self reads its own value");
    expect(runs).toBe(1);
  });

  test("a computed that reads itself after writes that cancel out fails with a cycle error", () => {
    const s = signal(5);
    const t = signal(0);
    const self: ReadonlyReactiveValue<number> = computed(
      () => {
        const value = s();
        if (t() === 1) {
          s.set(7);
          s.set(5);
          return self();
        }
        return value;
      },
      { name: "self" }
    );
    expect(self()).toBe(5);
    t.set(1);
    expect(() => self()).toThrow("Cycle detected: self reads its own value");
  });

  test("two computeds reading each other fail with a cycle error", () => {
    let runs = 0;
    const a: ReadonlyReactiveValue<number> = computed(() => (++runs > 50 ? 0 : b() + 1), {
      name: "a",
    });
    const b: ReadonlyReactiveValue<number> = computed(() => (++runs > 50 ? 0 : a() + 1), {
      name: "b",
    });
    expect(() => a()).toThrow("Cycle detected: a reads its own value");
    expect(runs).toBe(2);
  });

  test("a computed that caught its cycle error recovers once it stops reading itself", () => {
    const mode = signal(0);
    const c: ReadonlyReactiveValue<number> = computed(() => {
      if (mode() === 0) {
        try {
          return c();
        } catch {
          return -1;
        }
      }
      return mode();
    });
    expect(c()).toBe(-1);
    mode.set(1);
    expect(c()).toBe(1);
  });
});

describe("a write during its own run", () => {
  test("a getter that writes a source it read ends out of date: the next read recomputes it", () => {
    const s = signal(1);
    const c = computed(() => {
      s.set(s() + 1);
      return s();
    });
    expect([c(), s(), c(), s()]).toEqual([2, 2, 3, 3]);
  });

  test("a getter that initializes what it reads recomputes once more, then caches", () => {
    const cache = signal<number | null>(null);
    let runs = 0;
    const c = computed(() => {
      runs++;
      if (cache() === null) {
        cache.set(42);
      }
      return cache();
    });
    expect([c(), runs]).toEqual([42, 1]);
    expect([c(), runs]).toEqual([42, 2]);
    expect([c(), runs]).toEqual([42, 2]);
  });

  test("a write the getter reverts before it returns changes nothing for it", () => {
    const s = signal(1);
    let runs = 0;
    const c = computed(() => {
      runs++;
      const value = s();
      s.set(value + 1);
      s.set(value);
      return value;
    });
    expect([c(), c(), runs]).toEqual([1, 1, 1]);
  });

  test("a write to a source it reads later in the run changes nothing for it", () => {
    const s = signal(1);
    const other = signal(0, { equals: false });
    let runs = 0;
    let write = false;
    const c = computed(() => {
      runs++;
      const value = s();
      if (write) {
        write = false;
        s.set(value + 1);
        other.set(5);
        s.set(value);
      }
      return value + other();
    });
    expect([c(), runs]).toEqual([1, 1]);
    other.set(0);
    write = true;
    expect([c(), runs]).toEqual([6, 2]);
    expect([c(), runs]).toEqual([6, 2]);
  });

  test("through a computed it reads, the same", () => {
    const s = signal(1);
    const double = computed(() => s() * 2);
    const c = computed(() => {
      const value = double();
      s.set(s() + 1);
      return value;
    });
    expect([c(), s()]).toEqual([2, 2]);
    expect([c(), s()]).toEqual([4, 3]);
  });

  test("an effect reading such a computed still follows it", async () => {
    const s = signal(0);
    const c = computed(() => {
      s.set(s() + 1);
      return s();
    });
    const seen: number[] = [];
    effect(() => {
      seen.push(c());
    });
    expect(seen).toEqual([1]);
    s.set(10);
    await waitScheduler();
    expect(seen.length).toBe(2);
    expect(seen[1]).toBe(s());
    s.set(20);
    await waitScheduler();
    expect(seen.length).toBe(3);
    expect(seen[2]).toBe(s());
  });

  test("an effect still follows a computed it saw change during its run when its other reader lets it go", async () => {
    const s = signal(0);
    const c = computed(() => s(), { name: "c" });
    const disposeOther = effect(() => {
      c();
    });
    const seen: number[] = [];
    effect(() => {
      seen.push(c());
      if (seen.length === 1) {
        s.set(1);
        c();
        disposeOther();
      }
    });
    s.set(2);
    await waitScheduler();
    expect(seen).toEqual([0, 2]);
  });
});

describe("a write during a check", () => {
  test("an effect whose check ran a getter writing a source it checked already follows that source", async () => {
    const s = signal(0);
    const t = signal(0);
    const a = computed(() => s(), { name: "a" });
    const b = computed(
      () => {
        s.set(t() * 2);
        return 0;
      },
      { name: "b" }
    );
    const seen: number[] = [];
    effect(() => {
      seen.push(a());
      b();
    });
    t.set(1);
    await waitScheduler();
    expect(seen).toEqual([0]);
    s.set(5);
    await waitScheduler();
    expect(seen).toEqual([0, 5]);
  });
});

describe("an owned effect whose cleanup throws when its owner runs again", () => {
  class IntentionalTestError extends Error {
    override name = "IntentionalTestError";
  }
  const createOwnedEffect = () =>
    effect(() => () => {
      throw new IntentionalTestError("cleanup failed");
    });

  test("a computation that is not derived throws the cleanup's error after its run", async () => {
    const rejections = captureUnhandledRejections();
    const runs: number[] = [];
    const owner = createComputation(() => {
      runs.push(runs.length);
      createOwnedEffect();
    }, false);
    updateComputation(owner);
    owner.state = ComputationState.STALE;
    expect(() => updateComputation(owner)).toThrow("cleanup failed");
    expect(runs).toEqual([0, 1]);
    expect(await rejections()).toEqual([]);
  });

  test("a derived computation reports the cleanup's error as unhandled and returns its value", async () => {
    const rejections = captureUnhandledRejections();
    const owner = createComputation(() => {
      createOwnedEffect();
      return 1;
    }, true);
    updateComputation(owner);
    owner.state = ComputationState.STALE;
    updateComputation(owner);
    expect(owner.value).toBe(1);
    expect(await rejections()).toEqual(["IntentionalTestError: cleanup failed"]);
  });

  test("a run that throws too reports the cleanup's error as unhandled and throws its own", async () => {
    const rejections = captureUnhandledRejections();
    const owner = createComputation(() => {
      createOwnedEffect();
      if (owner.value === undefined && owner.version > 1) {
        throw new IntentionalTestError("run failed");
      }
      return 1;
    }, false);
    updateComputation(owner);
    owner.value = undefined;
    owner.state = ComputationState.STALE;
    expect(() => updateComputation(owner)).toThrow("run failed");
    expect(await rejections()).toEqual(["IntentionalTestError: cleanup failed"]);
  });

  test("a notification that throws too reports the cleanup's error as unhandled and throws its own", async () => {
    const rejections = captureUnhandledRejections();
    const owner = createComputation(() => {
      createOwnedEffect();
      return 1;
    }, false);
    updateComputation(owner);
    owner.onUpdated = () => {
      throw new IntentionalTestError("notification failed");
    };
    owner.state = ComputationState.STALE;
    expect(() => updateComputation(owner)).toThrow("notification failed");
    expect(await rejections()).toEqual(["IntentionalTestError: cleanup failed"]);
  });

  test("disposing a reader throws the error of disposing the source it was the last to read", () => {
    const source = createComputation(() => {
      createOwnedEffect();
      return 1;
    }, true);
    const reader = createComputation(() => {
      updateComputation(source);
      onReadAtom(source);
    }, false);
    updateComputation(reader);
    let error: unknown;
    try {
      disposeComputation(reader);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(IntentionalTestError);
    expect((error as Error).message).toBe("cleanup failed");
  });
});

describe("a failing source in a pending check", () => {
  test("the reader forwards no write after the failed check, nor after a notification that threw", () => {
    class IntentionalTestError extends Error {
      override name = "IntentionalTestError";
    }
    const s = signal(0);
    const failing = createComputation(() => {
      if (s() > 0) {
        throw new IntentionalTestError("source failed");
      }
      return s();
    }, true);
    const reader = createComputation(() => {
      updateComputation(failing);
      onReadAtom(failing);
    }, true);
    updateComputation(reader);
    s.set(1);
    reader.state = ComputationState.PENDING;
    reader.forward = true;
    expect(() => updateComputation(reader)).toThrow("source failed");
    expect(reader.forward).toBe(false);

    const t = signal(0);
    const steady = createComputation(() => t(), true);
    updateComputation(steady);
    steady.onUpdated = () => {
      throw new IntentionalTestError("notification failed");
    };
    steady.state = ComputationState.PENDING;
    steady.forward = true;
    expect(() => updateComputation(steady)).toThrow("notification failed");
    expect(steady.state).toBe(ComputationState.EXECUTED);
    expect(steady.forward).toBe(false);
  });

  test("the reader stays subscribed and runs again on its next change", async () => {
    class IntentionalTestError extends Error {
      override name = "IntentionalTestError";
    }
    const s = signal(0);
    const t = signal(0);
    const failing = createComputation(() => {
      if (s() > 0) {
        throw new IntentionalTestError("source failed");
      }
      return s();
    }, true);
    let runs = 0;
    const rejections = captureUnhandledRejections();
    effect(() => {
      runs++;
      updateComputation(failing);
      onReadAtom(failing);
      t();
    });
    s.set(1);
    await waitScheduler();
    expect(runs).toBe(1);
    expect(await rejections()).toEqual(["IntentionalTestError: source failed"]);
    t.set(1);
    await waitScheduler();
    expect(runs).toBe(2);
  });

  test("an effect the reader owns, due in the same flush, still runs, and on its next change", async () => {
    class IntentionalTestError extends Error {
      override name = "IntentionalTestError";
    }
    const s = signal(0);
    const t = signal(0);
    const failing = createComputation(() => {
      if (s() > 0) {
        throw new IntentionalTestError("source failed");
      }
      return s();
    }, true);
    const seen: number[] = [];
    const rejections = captureUnhandledRejections();
    effect(() => {
      updateComputation(failing);
      onReadAtom(failing);
      effect(() => {
        seen.push(t());
      });
    });
    t.set(1);
    s.set(1);
    await waitScheduler();
    expect(await rejections()).toEqual(["IntentionalTestError: source failed"]);
    t.set(2);
    await waitScheduler();
    expect(seen).toEqual([0, 1, 2]);
  });
});

describe("disposed reader", () => {
  test("a computed whose getter's effect has a throwing cleanup: the error surfaces, every source is released", () => {
    const manager = new PluginManager({});
    const s = signal(0);
    const a = signal(0);
    let cleanups = 0;
    const withEffect = manager.run(() =>
      computed(
        () => {
          effect(() => () => {
            cleanups++;
            throw new Error("cleanup failed");
          });
          return a();
        },
        { name: "withEffect" }
      )
    );
    const dispose = effect(() => {
      withEffect();
      s();
    });
    expect(dispose).toThrow("cleanup failed");
    expect(observersOf((s as any)[atomSymbol])).toEqual([]);
    expect(observersOf((a as any)[atomSymbol])).toEqual([]);
    expect(cleanups).toBe(1);
    manager.destroy();
    expect(cleanups).toBe(1);
  });

  test("a cascaded dispose that throws still releases every source and disposes its owner's effects", () => {
    const s = signal(0);
    const a = signal(0);
    const derived = createComputation(() => a(), true);
    const read = () => {
      updateComputation(derived);
      onReadAtom(derived);
    };
    let ownCleanups = 0;
    const owner = createComputation(() => {
      read();
      s();
    }, false);
    updateComputation(owner);
    derived.owned = new Set([
      () => {
        throw new Error("cleanup failed");
      },
    ]);
    owner.owned = new Set([() => ownCleanups++]);
    expect(() => disposeComputation(owner)).toThrow("cleanup failed");
    expect(observersOf((s as any)[atomSymbol])).toEqual([]);
    expect(observersOf((a as any)[atomSymbol])).toEqual([]);
    expect(owner.state).toBe(ComputationState.EXECUTED);
    expect(ownCleanups).toBe(1);
  });

  test("an effect disposed unsubscribes the computed it was the last observer of", async () => {
    const s = signal(1);
    const double = computed(() => s() * 2, { name: "double", detached: true });
    const dispose = effect(() => double());
    expect(observersOf((s as any)[atomSymbol])).toEqual([(double as any)[atomSymbol]]);
    dispose();
    expect(observersOf((s as any)[atomSymbol])).toEqual([]);
    expect(double()).toBe(2);
    s.set(2);
    expect(double()).toBe(4);
  });
});

describe("signal.trigger", () => {
  test("recomputes a computed and re-runs its readers when the value changed", async () => {
    let external = 1;
    const c = spyComputed(() => external);
    const e = spyEffect(() => c());
    e();
    expectSpy(e.spy, 1, { result: 1 });

    external = 2;
    signal.trigger(c);
    await waitScheduler();
    expectSpy(c.spy, 2);
    expectSpy(e.spy, 2, { result: 2 });
  });

  test("readers do not re-run when the recomputed value is equal", async () => {
    let external = 1;
    const c = spyComputed(() => external > 0);
    const e = spyEffect(() => c());
    e();
    expectSpy(e.spy, 1, { result: true });

    external = 2;
    signal.trigger(c);
    await waitScheduler();
    expectSpy(c.spy, 2);
    expectSpy(e.spy, 1);
  });

  test("propagates through the computeds reading it", async () => {
    let external = 1;
    const c1 = computed(() => external);
    const c2 = computed(() => c1() * 10);
    const e = spyEffect(() => c2());
    e();
    expectSpy(e.spy, 1, { result: 10 });

    external = 2;
    signal.trigger(c1);
    await waitScheduler();
    expectSpy(e.spy, 2, { result: 20 });
  });

  test("an in-place mutation reaches readers with equals: false only", async () => {
    const obj = { n: 1 };
    const sameRef = computed(() => obj);
    const noEquals = computed(() => obj, { equals: false });
    const e1 = spyEffect(() => sameRef().n);
    const e2 = spyEffect(() => noEquals().n);
    e1();
    e2();

    obj.n = 2;
    signal.trigger(sameRef);
    signal.trigger(noEquals);
    await waitScheduler();
    expectSpy(e1.spy, 1);
    expectSpy(e2.spy, 2, { result: 2 });
  });

  test("an unobserved computed recomputes on its next read", () => {
    let external = 1;
    const c = spyComputed(() => external);
    expect(c()).toBe(1);

    external = 2;
    expect(c()).toBe(1);
    signal.trigger(c);
    expect(c()).toBe(2);
    expectSpy(c.spy, 2);
  });

  test("an immediate reader runs in the trigger when the value changed", () => {
    let external = 1;
    const c = computed(() => external);
    const seen: number[] = [];
    immediateEffect(() => {
      seen.push(c());
    });

    external = 2;
    signal.trigger(c);
    expect(seen).toEqual([1, 2]);
  });
});
