import {
  Component,
  mount,
  onError,
  onWillStart,
  onWillUpdateProps,
  OwlError,
  props,
  proxy,
  signal,
  t,
  xml,
} from "../../src";
import {
  makeTestFixture,
  snapshotEverything,
  nextTick,
  useLogLifecycle,
  makeDeferred,
  nextMicroTick,
  render,
  steps,
  getConsoleOutput,
} from "../helpers";

let fixture: HTMLElement;

snapshotEverything();

beforeEach(() => {
  fixture = makeTestFixture();
});

describe("rendering semantics", () => {
  test("can render a parent without rendering child", async () => {
    class Child extends Component {
      static template = xml`child`;
      setup() {
        useLogLifecycle(this);
      }
    }

    class Parent extends Component {
      static template = xml`
        <t t-out="this.state.value"/>
        <Child/>
      `;
      static components = { Child };

      state = proxy({ value: "A" });
      setup() {
        useLogLifecycle(this);
      }
    }

    const parent = await mount(Parent, fixture);

    expect(fixture.innerHTML).toBe("Achild");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Parent:setup",
        "Parent:willStart",
        "Child:setup",
        "Child:willStart",
        "Child:mounted",
        "Parent:mounted",
      ]
    `);

    parent.state.value = "B";
    await nextTick();
    expect(fixture.innerHTML).toBe("Bchild");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Parent:willPatch",
        "Parent:patched",
      ]
    `);
  });

  test("can force a render to update sub tree", async () => {
    let childN = 0;
    let parentN = 0;
    class Child extends Component {
      static template = xml`<t t-set="noop" t-value="this.notify()"/>child`;
      notify() {
        childN++;
      }
    }

    class Parent extends Component {
      static template = xml`
        <t t-out="this.state.value"/>
        <Child/>
        <t t-set="noop" t-value="this.notify()"/>
      `;
      static components = { Child };

      state = { value: "A" };
      notify() {
        parentN++;
      }
    }

    const parent = await mount(Parent, fixture);

    expect(fixture.innerHTML).toBe("Achild");
    expect(parentN).toBe(1);
    expect(childN).toBe(1);

    parent.state.value = "B";
    render(parent, true);
    await nextTick();
    expect(fixture.innerHTML).toBe("Bchild");
    expect(parentN).toBe(2);
    expect(childN).toBe(2);
  });

  test("render with deep=true followed by render with deep=false work as expected", async () => {
    class Child extends Component {
      static template = xml`child<t t-out="this.state.getValue()"/>`;
      state = state;
      setup() {
        useLogLifecycle(this);
      }
    }

    class Parent extends Component {
      static template = xml`parent<t t-out="this.state.value"/><Child/>`;
      static components = { Child };

      state = proxy({ value: "A" });

      setup() {
        useLogLifecycle(this);
      }
    }
    let value = 3;
    const state = {
      getValue() {
        return value;
      },
    };

    const parent = await mount(Parent, fixture);

    expect(fixture.innerHTML).toBe("parentAchild3");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Parent:setup",
        "Parent:willStart",
        "Child:setup",
        "Child:willStart",
        "Child:mounted",
        "Parent:mounted",
      ]
    `);

    value = 4;
    render(parent, true);

    await nextMicroTick();
    await nextMicroTick();
    await nextMicroTick();
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Child:willUpdateProps",
      ]
    `);

    parent.state.value = "B";

    await nextTick();

    expect(fixture.innerHTML).toBe("parentBchild4");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Child:willUpdateProps",
        "Parent:willPatch",
        "Child:willPatch",
        "Child:patched",
        "Parent:patched",
      ]
    `);
  });

  test("props are proxy", async () => {
    class Child extends Component {
      static template = xml`<t t-out="this.props.a.b"/>`;
      props = props();
      setup() {
        useLogLifecycle(this);
      }
    }

    class Parent extends Component {
      static template = xml`
        <Child a="this.state"/>
      `;
      static components = { Child };

      state = proxy({ b: 1 });
      setup() {
        useLogLifecycle(this);
      }
    }

    const parent = await mount(Parent, fixture);
    expect(fixture.innerHTML).toBe("1");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Parent:setup",
        "Parent:willStart",
        "Child:setup",
        "Child:willStart",
        "Child:mounted",
        "Parent:mounted",
      ]
    `);

    parent.state.b = 3;
    await nextTick();
    expect(fixture.innerHTML).toBe("3");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Child:willPatch",
        "Child:patched",
      ]
    `);
  });

  test("props are proxy (nested prop)", async () => {
    class Child extends Component {
      static template = xml`<t t-out="this.props.a.b.c"/>`;
      props = props();

      setup() {
        useLogLifecycle(this);
      }
    }

    class Parent extends Component {
      static template = xml`
        <Child a="this.state"/>
      `;
      static components = { Child };

      state = proxy({ b: { c: 1 } });

      setup() {
        useLogLifecycle(this);
      }
    }

    const parent = await mount(Parent, fixture);
    expect(fixture.innerHTML).toBe("1");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Parent:setup",
        "Parent:willStart",
        "Child:setup",
        "Child:willStart",
        "Child:mounted",
        "Parent:mounted",
      ]
    `);

    parent.state.b.c = 3;
    await nextTick();
    expect(fixture.innerHTML).toBe("3");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Child:willPatch",
        "Child:patched",
      ]
    `);

    parent.state.b = { c: 444 };
    await nextTick();
    expect(fixture.innerHTML).toBe("444");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "Child:willPatch",
        "Child:patched",
      ]
    `);
  });

  test("works as expected for dynamic number of props", async () => {
    class Child extends Component {
      static template = xml`<t t-out="Object.keys(this.props).length"/>`;
      props = props();
    }

    class Parent extends Component {
      static template = xml`
        <Child t-props="this.state"/>
      `;
      static components = { Child };

      state: any = proxy({ b: 1 });
    }

    const parent = await mount(Parent, fixture);
    expect(fixture.innerHTML).toBe("1");
    parent.state.newkey = 3;
    await nextTick();
    expect(fixture.innerHTML).toBe("2");
  });

  test("rendering is atomic (for one subtree)", async () => {
    const def = makeDeferred();

    class C extends Component {
      static template = xml`<t t-out="this.props.obj.val"/>`;
      props = props();

      setup() {
        useLogLifecycle(this);
      }
    }

    class B extends Component {
      static template = xml`<C obj="this.props.obj"/>`;
      static components = { C };
      props = props();

      setup() {
        useLogLifecycle(this);
        onWillUpdateProps(() => def);
      }
    }

    class A extends Component {
      static template = xml`<t t-out="this.state.obj.val"/><B obj="this.state.obj"/>`;
      static components = { B };

      state = proxy({ obj: { val: 1 } });

      setup() {
        useLogLifecycle(this);
      }
    }

    const parent = await mount(A, fixture);
    expect(fixture.innerHTML).toBe("11");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "A:setup",
        "A:willStart",
        "B:setup",
        "B:willStart",
        "C:setup",
        "C:willStart",
        "C:mounted",
        "B:mounted",
        "A:mounted",
      ]
    `);

    parent.state.obj.val = 3;
    await nextTick();
    expect(fixture.innerHTML).toBe("33");
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "A:willPatch",
        "A:patched",
        "C:willPatch",
        "C:patched",
      ]
    `);

    def.resolve();
    await nextTick();
    expect(steps.splice(0)).toMatchInlineSnapshot(`[]`);
  });
});

test("force render in case of existing render", async () => {
  const def = makeDeferred();

  class C extends Component {
    static template = xml`C`;
    setup() {
      useLogLifecycle(this);
    }
  }
  class B extends Component {
    static template = xml`<C/><t t-out="this.props.val"/>`;
    static components = { C };
    props = props();
    setup() {
      useLogLifecycle(this);
      onWillUpdateProps(() => def);
    }
  }
  class A extends Component {
    static template = xml`<B val="this.state.val"/>`;
    static components = { B };
    state = proxy({ val: 1 });
    setup() {
      useLogLifecycle(this);
    }
  }
  const parent = await mount(A, fixture);
  expect(fixture.innerHTML).toBe("C1");
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "A:setup",
      "A:willStart",
      "B:setup",
      "B:willStart",
      "C:setup",
      "C:willStart",
      "C:mounted",
      "B:mounted",
      "A:mounted",
    ]
  `);

  parent.state.val = 2;
  await nextTick();
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "B:willUpdateProps",
    ]
  `);

  render(parent, true);
  await nextTick();
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "B:willUpdateProps",
    ]
  `);

  def.resolve();
  await nextTick();
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "C:willUpdateProps",
      "A:willPatch",
      "B:willPatch",
      "C:willPatch",
      "C:patched",
      "B:patched",
      "A:patched",
    ]
  `);
});

test("children, default props and renderings", async () => {
  class Child extends Component {
    static template = xml`child`;
    props = props({
      value: { optional: true, defaultValue: 1 },
    });
    setup() {
      useLogLifecycle(this);
    }
  }

  class Parent extends Component {
    static template = xml`
      <t t-out="this.state.value"/>
      <Child />
    `;
    static components = { Child };

    state = proxy({ value: "A" });
    setup() {
      useLogLifecycle(this);
    }
  }

  const parent = await mount(Parent, fixture);

  expect(fixture.innerHTML).toBe("Achild");
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "Parent:setup",
      "Parent:willStart",
      "Child:setup",
      "Child:willStart",
      "Child:mounted",
      "Parent:mounted",
    ]
  `);

  parent.state.value = "B";
  await nextTick();
  expect(fixture.innerHTML).toBe("Bchild");
  expect(steps.splice(0)).toMatchInlineSnapshot(`
    [
      "Parent:willPatch",
      "Parent:patched",
    ]
  `);
});

describe("render loop detection", () => {
  test("throws a clear error instead of freezing on a render loop (#1968)", async () => {
    class Child extends Component {
      static template = xml`<t t-out="this.props.value"/>`;
      props = props({ value: t.number(), inc: t.function() });
      setup() {
        this.props.inc();
      }
    }
    class Root extends Component {
      static components = { Child };
      static template = xml`<Child value="this.value()" inc="this.inc"/>`;
      value = signal(1);
      inc = () => this.value.set(this.value() + 1);
    }

    let error: any;
    await mount(Root, fixture, { test: true }).catch((e) => (error = e));

    expect(error).toBeInstanceOf(OwlError);
    expect(error.message).toMatch(/render loop/);
    expect(error.message).toContain("Root");
    expect(getConsoleOutput()).toEqual([]);
  });

  test("a child that keeps rendering itself under an uncommitted root is a render loop too", async () => {
    const def = makeDeferred();
    const errors: string[] = [];
    class Looping extends Component {
      static template = xml`<t t-out="this.bump()"/>`;
      state = proxy({ n: 0 });
      bump() {
        this.state.n = this.state.n + 1;
        return 1;
      }
    }
    class AsyncChild extends Component {
      static template = xml`async`;
      setup() {
        onWillStart(() => def);
      }
    }
    class Root extends Component {
      static components = { Looping, AsyncChild };
      static template = xml`<Looping/><AsyncChild/>`;
      setup() {
        onError((e) => errors.push(e.message));
      }
    }

    mount(Root, fixture, { test: true });
    await nextTick();
    await nextTick();
    expect(errors).toEqual([
      `Maximum render iterations (1000) exceeded. Component "Looping" is stuck in a render loop: ` +
        `rendering it keeps triggering another render before the DOM is updated. A common cause ` +
        `is updating reactive state during render or setup() — e.g. calling a parent's state ` +
        `setter from a child's setup().`,
    ]);
    def.resolve();
  });

  test("wide re-render under an uncommitted root is not a render loop", async () => {
    const shared = signal(0);
    const def = makeDeferred();

    class Child extends Component {
      static template = xml`<t t-out="this.shared()"/>`;
      shared = shared;
    }
    class AsyncChild extends Component {
      static template = xml`async`;
      setup() {
        onWillStart(() => def);
      }
    }
    class Root extends Component {
      static components = { Child, AsyncChild };
      static template = xml`
        <t t-foreach="this.ids" t-as="i" t-key="i"><Child/></t>
        <AsyncChild/>`;
      ids = [...Array(1001).keys()];
    }

    const promise = mount(Root, fixture, { test: true });
    await nextTick();
    shared.set(1);
    await nextTick();

    def.resolve();
    await promise;
    expect(fixture.textContent).toContain("async");
    expect(getConsoleOutput()).toEqual([]);
  });

  test("renders from separate tasks while no frame commits are not a render loop (#2062)", async () => {
    const n = signal(0);
    class Root extends Component {
      static template = xml`<t t-out="this.n()"/>`;
      n = n;
    }
    const root = await mount(Root, fixture, { test: true });
    const scheduler = root.__owl__.app.scheduler;
    const requestAnimationFrame = scheduler.requestAnimationFrame;
    let frame: FrameRequestCallback | null = null;
    scheduler.requestAnimationFrame = (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    };

    const updates = 1005;
    for (let i = 1; i <= updates; i++) {
      n.set(i);
      await new Promise((resolve) => setTimeout(resolve));
    }
    expect(fixture.innerHTML).toBe("0");

    scheduler.requestAnimationFrame = requestAnimationFrame;
    frame!(0);
    expect(fixture.innerHTML).toBe(String(updates));
    expect(getConsoleOutput()).toEqual([]);
  });

  test("a render loop going through an onWillStart that awaits a timer is still detected", async () => {
    class Child extends Component {
      static template = xml`<t t-out="this.props.value"/>`;
      props = props({ value: t.number(), inc: t.function() });
      setup() {
        onWillStart(async () => {
          await new Promise((resolve) => setTimeout(resolve));
          this.props.inc();
        });
      }
    }
    class Root extends Component {
      static components = { Child };
      static template = xml`<Child value="this.value()" inc="this.inc"/>`;
      value = signal(1);
      inc = () => this.value.set(this.value() + 1);
    }

    let error: any;
    await mount(Root, fixture, { test: true }).catch((e) => (error = e));

    expect(error).toBeInstanceOf(OwlError);
    expect(error.message).toMatch(/render loop/);
    expect(error.message).toContain("Root");
    expect(getConsoleOutput()).toEqual([]);
  });
});

test("node.renderFn can be wrapped during setup and the original called unbound", async () => {
  const steps: string[] = [];
  class Comp extends Component {
    static template = xml`<span t-out="this.state.n"/>`;
    state = proxy({ n: 1 });
    setup() {
      const node: any = this.__owl__;
      const render = node.renderFn;
      node.renderFn = (...args: any[]) => {
        steps.push("willRender");
        const bdom = render(...args);
        steps.push("rendered");
        return bdom;
      };
    }
  }
  const comp = await mount(Comp, fixture);
  expect(fixture.innerHTML).toBe("<span>1</span>");
  comp.state.n = 2;
  await nextTick();
  expect(fixture.innerHTML).toBe("<span>2</span>");
  expect(steps).toEqual(["willRender", "rendered", "willRender", "rendered"]);
});
