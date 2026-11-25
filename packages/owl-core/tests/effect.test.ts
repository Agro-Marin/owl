import {
  atomSymbol,
  computed,
  disposeComputation,
  effect,
  getCurrentComputation,
  immediateEffect,
  observersOf,
  proxy,
  signal,
  untrack,
  type Signal,
} from "../src";
import {
  captureUnhandledRejections,
  expectSpy,
  TestScope,
  waitSchedulerThenMicroTick,
} from "./helpers";

describe("effect", () => {
  test("effect runs directly", () => {
    const spy = vi.fn();
    effect(() => {
      spy();
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("effect tracks proxy properties", async () => {
    const state = proxy({ a: 1 });
    const spy = vi.fn();
    effect(() => spy(state.a));
    expectSpy(spy, 1, { args: [1] });
    state.a = 2;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 2, { args: [2] });
  });

  test("a key first read outside any computation is observed by the effect that reads it later", async () => {
    const state = proxy<{ a: number; b?: number }>({ a: 1 });
    expect(state.a).toBe(1);
    expect("b" in state).toBe(false);
    expect(Object.keys(state)).toEqual(["a"]);
    state.a = 2;

    const spy = vi.fn();
    effect(() => spy(state.a, "b" in state, Object.keys(state).length));
    expectSpy(spy, 1, { args: [2, false, 1] });
    state.a = 3;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 2, { args: [3, false, 1] });
    state.b = 1;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 3, { args: [3, true, 2] });
  });

  test("effect should unsubscribe previous dependencies", async () => {
    const state = proxy({ a: 1, b: 10, c: 100 });
    const spy = vi.fn();
    effect(() => {
      if (state.a === 1) {
        spy(state.b);
      } else {
        spy(state.c);
      }
    });
    expectSpy(spy, 1, { args: [10] });
    state.b = 20;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 2, { args: [20] });
    state.a = 2;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 3, { args: [100] });
    state.b = 30;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 3, { args: [100] });
    state.c = 200;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 4, { args: [200] });
  });

  test("effect should not run if dependencies do not change", async () => {
    const state = proxy({ a: 1 });
    const spy = vi.fn();
    effect(() => {
      spy(state.a);
    });
    expectSpy(spy, 1, { args: [1] });
    state.a = 1;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 1, { args: [1] });
    state.a = 2;
    await waitSchedulerThenMicroTick();
    expectSpy(spy, 2, { args: [2] });
  });

  test("an effect that throws during flush runs once per change, and again after recovering", async () => {
    class IntentionalTestError extends Error {
      override name = "IntentionalTestError";
    }
    const list = signal(["a"]);
    const lastValue = computed(() => list().at(-1));
    const uppercase = computed(() => {
      const v = lastValue();
      if (v === undefined) throw new IntentionalTestError("undefined value");
      return v.toUpperCase();
    });

    let runs = 0;
    let seen: string | undefined;
    const rejections = captureUnhandledRejections();
    effect(() => {
      runs++;
      seen = uppercase();
    });
    expect(runs).toBe(1);

    list.set([]);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(runs).toBe(2);
    expect(seen).toBe("A");
    expect(await rejections()).toEqual(["IntentionalTestError: undefined value"]);

    list.set(["b"]);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(runs).toBe(3);
    expect(seen).toBe("B");
  });

  test("a throwing effect does not stop the other effects of its batch", async () => {
    class IntentionalTestError extends Error {
      override name = "IntentionalTestError";
    }
    const s = signal(0);
    const log: string[] = [];
    const rejections = captureUnhandledRejections();
    effect(() => {
      if (s() === 1) {
        throw new IntentionalTestError("boom");
      }
      log.push(`a${s()}`);
    });
    effect(() => {
      log.push(`b${s()}`);
    });
    s.set(1);
    await waitSchedulerThenMicroTick();
    expect(log).toEqual(["a0", "b0", "b1"]);
    expect(await rejections()).toEqual(["IntentionalTestError: boom"]);
    s.set(2);
    await waitSchedulerThenMicroTick();
    expect(log).toEqual(["a0", "b0", "b1", "a2", "b2"]);
  });

  test("an effect whose first run throws is disposed", () => {
    const s = signal(0);
    const cleanup = vi.fn();
    const outer = effect(() => {
      expect(() =>
        effect(() => {
          s();
          throw new Error("first run");
        })
      ).toThrow("first run");
      return cleanup;
    });
    expect(observersOf((s as any)[atomSymbol]).length).toBe(0);
    outer();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test("eager source walk short-circuits once we know we have to re-run", async () => {
    const list = signal(["a"]);
    let lastValueRuns = 0;
    let uppercaseRuns = 0;
    const lastValue = computed(() => {
      lastValueRuns++;
      return list().at(-1);
    });
    const uppercase = computed(() => {
      uppercaseRuns++;
      return lastValue()!.toUpperCase();
    });

    let effectRuns = 0;
    effect(() => {
      effectRuns++;
      if (lastValue()) {
        uppercase();
      }
    });
    expect(effectRuns).toBe(1);
    expect(lastValueRuns).toBe(1);
    expect(uppercaseRuns).toBe(1);

    list.set([]);
    await waitSchedulerThenMicroTick();
    expect(effectRuns).toBe(2);
    expect(lastValueRuns).toBe(2);
    expect(uppercaseRuns).toBe(1);
  });

  test("an effect that writes the source of a computed it read keeps tracking the computed", async () => {
    const page = signal(3);
    const items = signal([1, 2, 3, 4, 5]);
    const visible = computed(() => items().slice(page() * 2, page() * 2 + 2));
    const seen: number[][] = [];
    effect(() => {
      const rows = visible();
      seen.push(rows);
      if (!rows.length) {
        page.set(2);
      }
    });
    expect(seen).toEqual([[]]);

    items.set([10, 20, 30, 40, 50, 60]);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([[], [50, 60]]);

    page.set(0);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([[], [50, 60], [10, 20]]);
  });

  test("a computed recomputed by a run invalidates a source that run read: it forwards the next write", async () => {
    const s = signal(1);
    const t = signal(0);
    const c = computed(() => s());
    const d = computed(() => c() * 10);
    const seen: number[] = [];
    effect(() => {
      t();
      seen.push(d() + untrack(() => c()));
    });
    expect(seen).toEqual([11]);
    disposeComputation((c as any)[atomSymbol]);
    s.set(2);
    t.set(1);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([11, 12]);
    s.set(3);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([11, 12, 33]);
  });

  test("an effect that resets a signal through a computed compares what it read, as it does for the signal", async () => {
    for (const throughComputed of [false, true]) {
      const s = signal(false);
      const read = throughComputed ? computed(() => s()) : s;
      let runs = 0;
      immediateEffect(() => {
        runs++;
        if (read()) {
          s.set(false);
        }
      });
      s.set(true);
      expect([s(), runs]).toEqual([false, 2]);
      s.set(true);
      expect([s(), runs]).toEqual([true, 2]);
      s.set(false);
      expect([s(), runs]).toEqual([false, 3]);
      s.set(true);
      expect([s(), runs]).toEqual([false, 4]);
    }
  });

  test("an effect a proxy write made stale still runs after a signal it read is set and set back", async () => {
    const state = proxy({ a: 1 });
    const s = signal(0);
    const seen: number[] = [];
    effect(() => {
      seen.push(state.a);
      s();
    });
    state.a = 2;
    s.set(1);
    s.set(0);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([1, 2]);
  });

  test("an effect a proxy write made stale still runs when a computed it read recomputes an equal value", async () => {
    const state = proxy({ a: 1 });
    const s = signal(0);
    const parity = computed(() => s() % 2);
    const seen: number[] = [];
    effect(() => {
      seen.push(state.a);
      parity();
    });
    state.a = 2;
    s.set(2);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([1, 2]);
  });

  test("a write that invalidates a chain of computeds a run read reaches it again", async () => {
    const s = signal(0);
    const c1 = computed(() => s() + 1);
    const c2 = computed(() => c1() * 10);
    const seen: number[] = [];
    effect(() => {
      const value = c2();
      seen.push(value);
      if (value === 10) {
        s.set(5);
      }
    });
    expect(seen).toEqual([10]);
    s.set(1);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([10, 20]);
    s.set(2);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual([10, 20, 30]);
  });

  test("an effect with a cleanup keeps its subscriptions, and its turn, across re-runs", async () => {
    const s = signal(0);
    const t = signal(0);
    const order: string[] = [];
    effect(() => {
      s();
      t();
      order.push("first");
      return () => {};
    });
    effect(() => {
      s();
      order.push("second");
    });
    t.set(1);
    await waitSchedulerThenMicroTick();
    expect(order).toEqual(["first", "second", "first"]);
    order.length = 0;
    s.set(1);
    await waitSchedulerThenMicroTick();
    expect(order).toEqual(["first", "second"]);
    expect(observersOf((s as any)[atomSymbol]).length).toBe(2);
  });

  test("effects, signals, stuff", async () => {
    const s1 = signal(1);
    const s2 = signal(0);
    let result = 0;
    effect(() => {
      result = s2();
    });
    effect(() => {
      s2.set(s1());
    });
    expect(s2()).toBe(1);
    expect(result).toBe(0);
    await waitSchedulerThenMicroTick();
    expect(result).toBe(1);
    s1.set(2);
    await waitSchedulerThenMicroTick();
    expect(s2()).toBe(2);
    await waitSchedulerThenMicroTick();
    expect(result).toBe(2);
  });

  describe("nested effects", () => {
    test("should track correctly", async () => {
      const state = proxy({ a: 1, b: 10 });
      const spy1 = vi.fn();
      const spy2 = vi.fn();
      effect(() => {
        spy1(state.a);
        if (state.a === 1) {
          effect(() => {
            spy2(state.b);
          });
        }
      });
      expectSpy(spy1, 1, { args: [1] });
      expectSpy(spy2, 1, { args: [10] });
      state.b = 20;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 1, { args: [1] });
      expectSpy(spy2, 2, { args: [20] });
      state.a = 2;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 2, { args: [2] });
      expectSpy(spy2, 2, { args: [20] });
      state.b = 30;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 2, { args: [2] });
      expectSpy(spy2, 2, { args: [20] });
    });
  });

  test("a parent due in the same flush runs before its child, which never runs stale", async () => {
    const a = signal(0);
    const b = signal(0);
    const seen: string[] = [];
    effect(() => {
      const parentValue = b();
      effect(() => {
        seen.push(`parent=${parentValue} a=${a()}`);
      });
    });
    a.set(1);
    b.set(1);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual(["parent=0 a=0", "parent=1 a=1"]);
  });

  test("a parent due under a grandparent whose check finds nothing changed still runs before its child", async () => {
    const a = signal(0);
    const b = signal(0);
    const c = signal(0);
    const seen: string[] = [];
    effect(() => {
      a();
      effect(() => {
        const parentValue = b();
        effect(() => {
          seen.push(`parent=${parentValue} c=${c()}`);
        });
      });
    });
    c.set(1);
    a.set(1);
    a.set(0);
    b.set(1);
    await waitSchedulerThenMicroTick();
    expect(seen).toEqual(["parent=0 c=0", "parent=1 c=1"]);
  });

  describe("effects created by a computed", () => {
    test("a detached one is owned by nothing: not its observers, and kept across its recomputes", async () => {
      const n = signal(0);
      const other = signal(0);
      const spy = vi.fn();
      let memo: (() => void) | null = null;
      const c = computed(() => {
        const value = n();
        memo ??= effect(() => spy(other()), { detached: true });
        return value;
      });
      const reader = vi.fn();
      effect(() => reader(c()));
      expectSpy(spy, 1, { args: [0] });

      n.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(reader, 2, { args: [1] });

      other.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [1] });
      expectSpy(reader, 2, { args: [1] });
      memo!();
    });

    test("are the computed's: one made on every recompute replaces the previous one", async () => {
      const n = signal(0);
      const other = signal(0);
      const spy = vi.fn();
      const c = computed(() => {
        const value = n();
        effect(() => spy(other()));
        return value;
      });
      effect(() => c());
      n.set(1);
      await waitSchedulerThenMicroTick();
      n.set(2);
      await waitSchedulerThenMicroTick();
      spy.mockClear();
      other.set(1);
      await waitSchedulerThenMicroTick();
      expect(spy).toHaveBeenCalledTimes(1);
    });

    test("do not keep the computed observed, and die with it", async () => {
      const other = signal(0);
      const spy = vi.fn();
      const c = computed(() => {
        effect(() => spy(other()));
        return 1;
      });
      c();
      disposeComputation((c as any)[atomSymbol]);
      expect(observersOf((c as any)[atomSymbol]).length).toBe(0);
      other.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 1, { args: [0] });
    });
  });

  describe("unsubscribe", () => {
    test("B re-running unsubscribes nested A, which prevents C from re-running", async () => {
      const source = signal(1);
      const sortKey = signal("asc");
      const result = signal(0);

      const spyA = vi.fn();
      const spyC = vi.fn();

      effect(() => {
        spyC(result());
      });

      let aCreated = false;
      effect(() => {
        sortKey();
        if (!aCreated) {
          aCreated = true;
          effect(() => {
            const v = source();
            spyA(v);
            result.set(v * 10);
          });
        }
      });

      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 1, { args: [1] });
      expectSpy(spyC, 2, { args: [10] });

      source.set(2);
      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 2, { args: [2] });
      expectSpy(spyC, 3, { args: [20] });

      sortKey.set("desc");
      await waitSchedulerThenMicroTick();

      source.set(3);
      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 2, { args: [2] });
      expectSpy(spyC, 3, { args: [20] });
    });

    test("creating A with { detached: true } escapes B's ownership", async () => {
      const source = signal(1);
      const sortKey = signal("asc");
      const result = signal(0);

      const spyA = vi.fn();
      const spyC = vi.fn();

      effect(() => {
        spyC(result());
      });

      let aCreated = false;
      effect(() => {
        sortKey();
        if (!aCreated) {
          aCreated = true;
          effect(
            () => {
              const v = source();
              spyA(v);
              result.set(v * 10);
            },
            { detached: true }
          );
        }
      });

      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 1, { args: [1] });
      expectSpy(spyC, 2, { args: [10] });

      source.set(2);
      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 2, { args: [2] });
      expectSpy(spyC, 3, { args: [20] });

      sortKey.set("desc");
      await waitSchedulerThenMicroTick();

      source.set(3);
      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 3, { args: [3] });
      expectSpy(spyC, 4, { args: [30] });
    });

    test("disposing a parent effect removes child effect's sources", async () => {
      const a = signal(1);
      const b = signal(10);
      const spyA = vi.fn();
      const cleanupA = vi.fn();

      const disposeB = effect(() => {
        a();
        effect(() => {
          spyA(b());
          return cleanupA;
        });
      });
      expectSpy(spyA, 1, { args: [10] });
      expect(cleanupA).toHaveBeenCalledTimes(0);

      disposeB();
      expect(cleanupA).toHaveBeenCalledTimes(1);

      b.set(20);
      await waitSchedulerThenMicroTick();
      expectSpy(spyA, 1, { args: [10] });
    });

    test("should be able to unsubscribe", async () => {
      const state = proxy({ a: 1 });
      const spy = vi.fn();
      const unsubscribe = effect(() => {
        spy(state.a);
      });
      expectSpy(spy, 1, { args: [1] });
      state.a = 2;
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [2] });
      unsubscribe();
      state.a = 3;
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [2] });
    });

    test("disposing an effect after a queued signal write skips the re-run", async () => {
      const s = signal(1);
      const spy = vi.fn();
      const dispose = effect(() => {
        spy(s());
      });
      expectSpy(spy, 1, { args: [1] });
      s.set(2);
      dispose();
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 1, { args: [1] });
    });

    test("disposing an effect skips queued re-run from a derived dependency", async () => {
      const s = signal(1);
      const c = computed(() => s() * 2);
      const spy = vi.fn();
      const dispose = effect(() => {
        spy(c());
      });
      expectSpy(spy, 1, { args: [2] });
      s.set(2);
      dispose();
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 1, { args: [2] });
    });

    test("effect should call cleanup function", async () => {
      const state = proxy({ a: 1 });
      const spy = vi.fn();
      const cleanup = vi.fn();
      effect(() => {
        spy(state.a);
        return cleanup;
      });
      expectSpy(spy, 1, { args: [1] });
      expect(cleanup).toHaveBeenCalledTimes(0);
      state.a = 2;
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [2] });
      expect(cleanup).toHaveBeenCalledTimes(1);
      state.a = 3;
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 3, { args: [3] });
      expect(cleanup).toHaveBeenCalledTimes(2);
    });
    test("should call cleanup when unsubscribing nested effects", async () => {
      const state = proxy({ a: 1, b: 10, c: 100 });
      const spy1 = vi.fn();
      const spy2 = vi.fn();
      const spy3 = vi.fn();
      const cleanup1 = vi.fn();
      const cleanup2 = vi.fn();
      const cleanup3 = vi.fn();
      const unsubscribe = effect(() => {
        spy1(state.a);
        if (state.a === 1) {
          effect(() => {
            spy2(state.b);
            return cleanup2;
          });
        }
        effect(() => {
          spy3(state.c);
          return cleanup3;
        });
        return cleanup1;
      });
      expectSpy(spy1, 1, { args: [1] });
      expectSpy(spy2, 1, { args: [10] });
      expectSpy(spy3, 1, { args: [100] });
      expect(cleanup1).toHaveBeenCalledTimes(0);
      expect(cleanup2).toHaveBeenCalledTimes(0);
      expect(cleanup3).toHaveBeenCalledTimes(0);
      state.b = 20;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 1, { args: [1] });
      expectSpy(spy2, 2, { args: [20] });
      expectSpy(spy3, 1, { args: [100] });
      expect(cleanup1).toHaveBeenCalledTimes(0);
      expect(cleanup2).toHaveBeenCalledTimes(1);
      expect(cleanup3).toHaveBeenCalledTimes(0);
      (global as any).d = true;
      state.a = 2;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 2, { args: [2] });
      expectSpy(spy2, 2, { args: [20] });
      expectSpy(spy3, 2, { args: [100] });
      expect(cleanup1).toHaveBeenCalledTimes(1);
      expect(cleanup2).toHaveBeenCalledTimes(2);
      expect(cleanup3).toHaveBeenCalledTimes(1);
      state.b = 30;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 2, { args: [2] });
      expectSpy(spy2, 2, { args: [20] });
      expectSpy(spy3, 2, { args: [100] });
      expect(cleanup1).toHaveBeenCalledTimes(1);
      expect(cleanup2).toHaveBeenCalledTimes(2);
      expect(cleanup3).toHaveBeenCalledTimes(1);
      unsubscribe();
      expect(cleanup1).toHaveBeenCalledTimes(2);
      expect(cleanup2).toHaveBeenCalledTimes(2);
      expect(cleanup3).toHaveBeenCalledTimes(2);
      state.a = 4;
      state.b = 40;
      state.c = 400;
      await waitSchedulerThenMicroTick();
      expectSpy(spy1, 2, { args: [2] });
      expectSpy(spy2, 2, { args: [20] });
      expectSpy(spy3, 2, { args: [100] });
      expect(cleanup1).toHaveBeenCalledTimes(2);
      expect(cleanup2).toHaveBeenCalledTimes(2);
      expect(cleanup3).toHaveBeenCalledTimes(2);
    });

    test("dispose called inside another effect: cleanup's atom reads do not leak to outer", async () => {
      const cleanupSignal = signal(0);
      let cleanupRuns = 0;

      const dispose = effect(() => {
        return () => {
          cleanupSignal();
          cleanupRuns++;
        };
      });
      expect(cleanupRuns).toBe(0);

      let outerRuns = 0;
      let outerDisposed = false;
      effect(() => {
        outerRuns++;
        if (!outerDisposed) {
          outerDisposed = true;
          dispose();
        }
      });
      expect(outerRuns).toBe(1);
      expect(cleanupRuns).toBe(1);

      cleanupSignal.set(1);
      await waitSchedulerThenMicroTick();
      expect(outerRuns).toBe(1);
    });

    test("a cleanup that throws on dispose still disposes the children, and the caller gets the error", async () => {
      const childDep = signal(0);
      const childSpy = vi.fn();
      const childCleanup = vi.fn();
      const dispose = effect(() => {
        effect(() => {
          childSpy(childDep());
          return childCleanup;
        });
        return () => {
          throw new Error("cleanup failed");
        };
      });
      expect(() => dispose()).toThrow("cleanup failed");
      expect(childCleanup).toHaveBeenCalledTimes(1);
      childDep.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(childSpy, 1, { args: [0] });
    });

    test("an effect whose cleanup throws still runs, and keeps running on later changes", async () => {
      class IntentionalTestError extends Error {
        override name = "IntentionalTestError";
      }
      const s = signal(0);
      const spy = vi.fn();
      const cleanups: number[] = [];
      const rejections = captureUnhandledRejections();
      effect(() => {
        const value = s();
        spy(value);
        return () => {
          cleanups.push(value);
          if (value === 0) {
            throw new IntentionalTestError("cleanup failed");
          }
        };
      });
      s.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [1] });
      s.set(2);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 3, { args: [2] });
      expect(cleanups).toEqual([0, 1]);
      expect(await rejections()).toEqual(["IntentionalTestError: cleanup failed"]);
    });

    test("a throwing cleanup run by dispose() inside another effect leaves the outer one tracking", async () => {
      const dispose = effect(() => () => {
        throw new Error("cleanup failed");
      });
      const later = signal(0);
      const spy = vi.fn();
      effect(() => {
        try {
          dispose();
        } catch {}
        spy(later());
      });
      later.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [1] });
    });

    test("an effect disposed by its own run stays disposed, and the cleanup it returns runs", async () => {
      const s = signal(0);
      const after = signal(0);
      const spy = vi.fn();
      const cleanups: number[] = [];
      const dispose: () => void = effect(() => {
        const value = s();
        if (value === 1) {
          dispose();
        }
        spy(value, after());
        return () => cleanups.push(value);
      });
      s.set(1);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [1, 0] });
      expect(cleanups).toEqual([0, 1]);
      after.set(1);
      s.set(2);
      await waitSchedulerThenMicroTick();
      expectSpy(spy, 2, { args: [1, 0] });
    });

    test("a child effect that disposes its parent while it runs stays disposed, and its cleanup runs", async () => {
      const open = signal(false);
      const value = signal(0);
      const steps: string[] = [];
      const disposeParent = effect(() => {
        effect(() => {
          if (!open()) {
            return undefined;
          }
          disposeParent();
          steps.push(`child read ${value()}`);
          return () => steps.push("child cleanup");
        });
      });
      open.set(true);
      await waitSchedulerThenMicroTick();
      expect(steps).toEqual(["child read 0", "child cleanup"]);

      value.set(1);
      await waitSchedulerThenMicroTick();
      expect(steps).toEqual(["child read 0", "child cleanup"]);
    });
  });
});

describe("effects created by a scoped computed", () => {
  test("live with the computed's last run, and die with it, not with its scope while it is observed", async () => {
    const dep = signal(0);
    const n = signal(0);
    let runs = 0;
    const scope = new TestScope({});
    const c = scope.run(() =>
      computed(() => {
        n();
        effect(() => {
          dep();
          runs++;
        });
        return 1;
      })
    );
    const disposeReader = effect(() => c());
    n.set(1);
    await waitSchedulerThenMicroTick();
    runs = 0;
    dep.set(1);
    await waitSchedulerThenMicroTick();
    expect(runs).toBe(1);
    scope.finalize(() => {});
    dep.set(2);
    await waitSchedulerThenMicroTick();
    expect(runs).toBe(2);
    disposeReader();
    dep.set(3);
    await waitSchedulerThenMicroTick();
    expect(runs).toBe(2);
  });
});

describe("cleanup order", () => {
  test("the cleanups of an effect's children run before its own, on a re-run and on dispose", () => {
    const a = signal(0);
    const log: string[] = [];
    const dispose = immediateEffect(() => {
      a();
      log.push("outer:run");
      immediateEffect(() => {
        log.push("inner:run");
        return () => log.push("inner:cleanup");
      });
      return () => log.push("outer:cleanup");
    });
    log.length = 0;
    a.set(1);
    expect(log).toEqual(["inner:cleanup", "outer:cleanup", "outer:run", "inner:run"]);
    log.length = 0;
    dispose();
    expect(log).toEqual(["inner:cleanup", "outer:cleanup"]);
  });
});

describe("disposed by its own cleanup", () => {
  test("an effect its cleanup disposes does not run again", async () => {
    const s = signal(0);
    const log: string[] = [];
    const dispose = effect(() => {
      log.push(`run ${s()}`);
      return () => {
        log.push("cleanup");
        if (s() === 1) {
          dispose();
        }
      };
    });
    s.set(1);
    await waitSchedulerThenMicroTick();
    expect(log).toEqual(["run 0", "cleanup"]);
    expect(observersOf((s as any)[atomSymbol])).toEqual([]);
    s.set(2);
    await waitSchedulerThenMicroTick();
    expect(log).toEqual(["run 0", "cleanup"]);
  });
});

describe("disposed by its own run", () => {
  test("an effect that disposes itself and then throws keeps no subscription", async () => {
    const s = signal(0);
    const other = signal(0);
    let runs = 0;
    const dispose = immediateEffect(() => {
      runs++;
      if (s() === 1) {
        dispose();
        other();
        throw new Error("after dispose");
      }
    });
    expect(() => s.set(1)).toThrow("after dispose");
    expect(observersOf((s as any)[atomSymbol])).toEqual([]);
    expect(observersOf((other as any)[atomSymbol])).toEqual([]);
    other.set(1);
    await waitSchedulerThenMicroTick();
    expect(runs).toBe(2);
  });

  test("an effect that disposes itself and then throws keeps its error when dropping a source throws", async () => {
    const rejections = captureUnhandledRejections();
    const go = signal(false);
    const t = signal(0);
    const c = computed(
      () => {
        effect(() => () => {
          throw new Error("inner cleanup");
        });
        return 1;
      },
      { detached: true }
    );
    const created: number[] = [];
    const stop: () => void = immediateEffect(() => {
      if (go()) {
        stop();
        c();
        effect(() => created.push(t()));
        throw new Error("run error");
      }
    });
    expect(() => go.set(true)).toThrow("run error");
    expect(await rejections()).toEqual(["Error: inner cleanup"]);
    t.set(1);
    await waitSchedulerThenMicroTick();
    expect(created).toEqual([0]);
  });

  test("an immediate effect that disposed itself is not run again by a write later in that run", () => {
    const x = signal(0);
    const go = signal(0);
    let runs = 0;
    const dispose: () => void = immediateEffect(() => {
      runs++;
      if (go()) {
        dispose();
        x();
        x.set(1);
      }
    });
    expect(() => go.set(1)).not.toThrow();
    expect(runs).toBe(2);
    expect(observersOf((x as any)[atomSymbol])).toEqual([]);
  });
});

describe("returned value", () => {
  test("an effect keeps what it returns only when it is a cleanup function", () => {
    const list = signal([1, 2, 3]);
    let computation: any;
    const dispose = effect(() => {
      computation = getCurrentComputation();
      return list();
    });
    expect(computation.value).toBeUndefined();
    dispose();
  });
});

describe("flush scheduling", () => {
  // A write that queues an effect while no flush is scheduled schedules one:
  // a promise callback queued before that write runs before the effect.
  async function order(prepare: (s: Signal<number>) => void): Promise<string[]> {
    const s = signal(0);
    const unobserved = signal(0);
    const u = signal(0);
    const log: string[] = [];
    effect(() => {
      if (s() === 1) {
        unobserved.set(1);
        s.set(2);
        Promise.resolve().then(() => log.push("microtask"));
        u.set(1);
      }
    });
    effect(() => {
      if (u()) log.push("effect");
    });
    prepare(s);
    s.set(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return log;
  }

  test("a write that queues nothing schedules no flush, whatever an earlier write queued", async () => {
    expect(await order(() => {})).toEqual(["microtask", "effect"]);
    expect(
      await order(() => {
        const other = signal(0);
        effect(() => other());
        other.set(1);
      })
    ).toEqual(["microtask", "effect"]);
  });

  test("a write that queues again a disposal the flush will run schedules no flush", async () => {
    expect(
      await order((s) => {
        const unread = computed(() => s());
        unread();
      })
    ).toEqual(["microtask", "effect"]);
  });
});
