import { compile } from "@odoo/owl-compiler";
import {
  App,
  Component,
  mount,
  onMounted,
  onWillDestroy,
  onPatched,
  onWillPatch,
  onWillStart,
  props,
  proxy,
  xml,
} from "../../src";
import { useApp } from "../../src/hooks";
import { STATUS, status } from "../../src/status";
import {
  makeTestFixture,
  snapshotEverything,
  nextTick,
  elem,
  useLogLifecycle,
  makeDeferred,
  nextMicroTick,
  steps,
  render,
} from "../helpers";

let fixture: HTMLElement;

snapshotEverything();

beforeEach(() => {
  fixture = makeTestFixture();
});

describe("app", () => {
  test("a mounted root does not keep the components of its first render alive", async () => {
    const { setFlagsFromString } = await import("node:v8");
    const { runInNewContext } = await import("node:vm");
    setFlagsFromString("--expose-gc");
    const gc: () => void = runInNewContext("gc");

    let childRef: WeakRef<object> | null = null;
    class Child extends Component {
      static template = xml`<span>child</span>`;
      setup() {
        childRef = new WeakRef(this);
      }
    }
    class Parent extends Component {
      static template = xml`<div><Child t-if="this.state.show"/></div>`;
      static components = { Child };
      state = proxy({ show: true });
    }

    const app = new App();
    const root = app.createRoot(Parent);
    const parent = await root.mount(fixture);
    parent.state.show = false;
    await nextTick();
    expect(fixture.innerHTML).toBe("<div></div>");
    expect(root.prepared).toBe(true);

    // a WeakRef target is kept until the end of the current task
    await new Promise((resolve) => setTimeout(resolve));
    gc();
    expect(childRef!.deref()).toBe(undefined);
    app.destroy();
  });

  test("destroy remove the widget from the DOM", async () => {
    class SomeComponent extends Component {
      static template = xml`<div/>`;
    }

    const app = new App();
    const comp = await app.createRoot(SomeComponent).mount(fixture);
    const el = elem(comp);
    expect(document.contains(el)).toBe(true);
    app.destroy();
    expect(document.contains(el)).toBe(false);
    expect(status(comp)).toBe("destroyed");
  });

  test("can configure an app with props", async () => {
    class SomeComponent extends Component {
      static template = xml`<div t-out="this.props.value"/>`;
      props = props();
    }

    const app = new App();
    await app.createRoot(SomeComponent, { props: { value: 333 } }).mount(fixture);
    expect(fixture.innerHTML).toBe("<div>333</div>");
  });

  test("can mount app in an iframe", async () => {
    class SomeComponent extends Component {
      static template = xml`<div class="my-div"/>`;
    }

    const iframe = document.createElement("iframe");
    fixture.appendChild(iframe);
    const app = new App();
    const iframeDoc = iframe.contentDocument!;
    const comp = await app.createRoot(SomeComponent).mount(iframeDoc.body);
    const div = iframeDoc.querySelector(".my-div");
    expect(div).not.toBe(null);
    expect(iframeDoc.contains(div)).toBe(true);
    app.destroy();
    expect(iframeDoc.contains(div)).toBe(false);
    expect(status(comp)).toBe("destroyed");
  });

  test("app: clear scheduler tasks on destroy", async () => {
    let def = makeDeferred();
    class B extends Component {
      static template = xml`B`;
      setup() {
        useLogLifecycle(this);
        onWillStart(() => def);
      }
    }
    class A extends Component {
      static template = xml`A<t t-if="this.state.value"><B/></t>`;
      static components = { B };
      state = proxy({ value: false });
      setup() {
        useLogLifecycle(this);
      }
    }

    const app = new App();
    const comp = await app.createRoot(A).mount(fixture);
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "A:setup",
        "A:willStart",
        "A:mounted",
      ]
    `);

    comp.state.value = true;
    await nextTick();
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "B:setup",
        "B:willStart",
      ]
    `);

    render(comp);
    await nextMicroTick();
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "B:willDestroy",
        "B:setup",
        "B:willStart",
      ]
    `);

    app.destroy();
    expect(steps.splice(0)).toMatchInlineSnapshot(`
      [
        "A:willUnmount",
        "B:willDestroy",
        "A:willDestroy",
      ]
    `);
  });

  test("destroying one root does not mount another pending root", async () => {
    const steps: string[] = [];

    class A extends Component {
      static template = xml`<span>A</span>`;
    }

    class B extends Component {
      static template = xml`<span>B</span>`;
      setup() {
        onMounted(() => steps.push("B:mounted"));
      }
    }

    const app = new App();
    const rootA = app.createRoot(A);
    await rootA.mount(fixture);

    const target = document.createElement("div");
    document.body.appendChild(target);
    const rootB = app.createRoot(B);
    const mountedB = rootB.mount(target);
    expect(target.innerHTML).toBe("");

    rootA.destroy();
    expect(target.innerHTML).toBe("");
    expect(steps).toEqual([]);

    await mountedB;
    expect(target.innerHTML).toBe("<span>B</span>");
    expect(steps).toEqual(["B:mounted"]);
    app.destroy();
    target.remove();
  });

  test("destroying an app does not mount pending roots", async () => {
    const steps: string[] = [];

    class A extends Component {
      static template = xml`<span>A</span>`;
    }

    class B extends Component {
      static template = xml`<span>B</span>`;
      setup() {
        onMounted(() => steps.push("B:mounted"));
      }
    }

    const app = new App();
    await app.createRoot(A).mount(fixture);

    const target = document.createElement("div");
    document.body.appendChild(target);
    app.createRoot(B).mount(target);
    expect(target.innerHTML).toBe("");

    app.destroy();
    expect(target.innerHTML).toBe("");
    expect(steps).toEqual([]);
    target.remove();
  });

  test("can load templates from an object name-string", async () => {
    const templates = {
      hello: `<div class="hello">hello</div>`,
      world: `<div>world</div>`,
    };
    class SomeComponent extends Component {
      static template = "hello";
    }

    const app = new App({ templates });
    await app.createRoot(SomeComponent).mount(fixture);
    expect(fixture.querySelector(".hello")).toBeDefined();
    expect(Object.keys(app.templates)).toEqual(["hello"]);
    expect(Object.keys(app.rawTemplates)).toEqual(["hello", "world"]);
  });

  test("can load precompiled templates from an object name-fn", async () => {
    const templates = {
      hello: compile(`<div class="hello">hello</div>`),
      world: compile(`<div>world</div>`),
    };
    class SomeComponent extends Component {
      static template = "hello";
    }

    const app = new App({ templates });
    await app.createRoot(SomeComponent).mount(fixture);
    expect(fixture.innerHTML).toBe(`<div class="hello">hello</div>`);
    expect(Object.keys(app.rawTemplates)).toEqual(["hello", "world"]);
  });

  test("can mix string and precompiled templates in the templates config", async () => {
    const templates = {
      stringTpl: `<div class="from-string">hi</div>`,
      fnTpl: compile(`<div class="from-fn">hello</div>`),
    };
    class FromString extends Component {
      static template = "stringTpl";
    }
    class FromFn extends Component {
      static template = "fnTpl";
    }
    const app = new App({ templates });
    await app.createRoot(FromString).mount(fixture);
    expect(fixture.innerHTML).toBe(`<div class="from-string">hi</div>`);
    app.destroy();

    fixture = makeTestFixture();
    const app2 = new App({ templates });
    await app2.createRoot(FromFn).mount(fixture);
    expect(fixture.innerHTML).toBe(`<div class="from-fn">hello</div>`);
  });

  test("can call processTask twice in a row without crashing", async () => {
    class Child extends Component {
      static template = xml`<div/>`;
      setup() {
        onWillPatch(() => app.scheduler.processTasks());
      }
    }
    class SomeComponent extends Component {
      static template = xml`parent<Child/>`;
      static components = { Child };
    }

    const app = new App();
    await app.createRoot(SomeComponent).mount(fixture);
    expect(fixture.innerHTML).toBe("parent<div></div>");
  });

  test("processTasks called again from a commit's onWillPatch does not commit twice", async () => {
    const log: string[] = [];
    class Child extends Component {
      static template = xml`<div t-out="this.props.v"/>`;
      props = props();
      setup() {
        onWillPatch(() => {
          log.push("willPatch");
          app.scheduler.processTasks();
        });
        onPatched(() => log.push("patched"));
      }
    }
    class SomeComponent extends Component {
      static template = xml`parent<Child v="this.state.v"/>`;
      static components = { Child };
      state = proxy({ v: 1 });
    }

    const app = new App();
    const parent = await app.createRoot(SomeComponent).mount(fixture);
    parent.state.v = 2;
    await nextTick();
    expect(fixture.innerHTML).toBe("parent<div>2</div>");
    expect(log).toEqual(["willPatch", "patched"]);
  });

  test("can add functions to the bdom", async () => {
    const steps: string[] = [];
    class SomeComponent extends Component {
      static template = xml`<div t-on-click="() => __globals__.plop('click')" class="my-div"/>`;
    }
    const app = new App({
      globalValues: {
        plop: (string: any) => {
          steps.push(string);
        },
      },
    });
    await app.createRoot(SomeComponent).mount(fixture);
    expect(fixture.innerHTML).toBe(`<div class="my-div"></div>`);
    fixture.querySelector("div")!.click();
    expect(steps).toEqual(["click"]);
  });

  test("app creates and destroys a plugin manager", () => {
    const app = new App();
    expect(app.pluginManager.status).toBe(STATUS.MOUNTED);
    app.destroy();
    expect(app.pluginManager.status).toBe(STATUS.DESTROYED);
  });
});

describe("useApp", () => {
  test("destroy remove the widget from the DOM", async () => {
    let appFromComponent = null;
    class SomeComponent extends Component {
      static template = xml`<div/>`;
      setup() {
        appFromComponent = useApp();
      }
    }
    const app = new App();
    await app.createRoot(SomeComponent).mount(fixture);
    expect(appFromComponent).toBe(app);
  });

  test("destroying app does not crash if root component crashed in setup", async () => {
    class SomeComponent extends Component {
      static template = xml`<div/>`;
      setup() {
        throw new Error("setup error");
      }
    }

    const app = new App();
    const root = app.createRoot(SomeComponent);
    await expect(root.mount(fixture)).rejects.toThrow("setup error");
    expect(() => app.destroy()).not.toThrow();
  });
});

test("a test app loads its templates with the dev-mode checks", () => {
  const templates = `<templates><t t-name="dup">a</t><t t-name="dup">b</t></templates>`;
  expect(() => new App({ test: true, templates })).toThrow(
    "Template dup already defined with different content"
  );
});

test("app.destroy() finishes the teardown when an onWillDestroy throws, then rethrows", async () => {
  const steps: string[] = [];
  class Sibling extends Component {
    static template = xml`<i/>`;
    setup() {
      onWillDestroy(() => steps.push("sibling"));
    }
  }
  class Bad extends Component {
    static template = xml`<b/>`;
    setup() {
      onWillDestroy(() => steps.push("bad cleanup"));
      onWillDestroy(() => {
        throw new Error("willDestroy failed");
      });
    }
  }
  class Root extends Component {
    static template = xml`<div><Bad/><Sibling/></div>`;
    static components = { Bad, Sibling };
    setup() {
      onWillDestroy(() => steps.push("root"));
    }
  }
  const app = new App({ test: true });
  const root = await app.createRoot(Root).mount(fixture);
  const other = await app.createRoot(Sibling).mount(fixture);
  const bad = Object.values(root.__owl__.children).find((n) => n.component instanceof Bad)!;

  expect(() => app.destroy()).toThrow("willDestroy failed");
  expect(steps.sort()).toEqual(["bad cleanup", "root", "sibling", "sibling"]);
  expect(status(bad.component)).toBe("destroyed");
  expect(status(root)).toBe("destroyed");
  expect(status(other)).toBe("destroyed");
  expect(fixture.innerHTML).toBe("");
  expect(app.destroyed).toBe(true);
});

test("a destroyed app creates no root", () => {
  class Root extends Component {
    static template = xml`<div/>`;
  }
  const app = new App({ test: true });
  app.destroy();
  expect(() => app.createRoot(Root)).toThrow("Cannot create a root in a destroyed app");
  expect(app.roots.size).toBe(0);
});

describe("mount()", () => {
  test("a failed mount leaves no app behind", async () => {
    const log: string[] = [];
    class C extends Component {
      static template = xml`<div/>`;
      setup() {
        onWillDestroy(() => log.push("destroyed"));
      }
    }
    const before = App.apps.size;
    await expect(mount(C, document.createElement("div"))).rejects.toThrow(
      "Cannot mount a component on a detached dom node"
    );
    expect(App.apps.size).toBe(before);
    expect(log).toEqual(["destroyed"]);
  });

  test("a target that left the document before the render finished is refused, and what it holds is left", async () => {
    const target = document.createElement("div");
    target.innerHTML = "<hr>";
    document.body.appendChild(target);
    const load = makeDeferred();
    class Slow extends Component {
      static template = xml`<p>slow</p>`;
      setup() {
        onWillStart(() => load);
      }
    }
    const app = new App({ test: true });
    const mounting = app.createRoot(Slow).mount(target);
    target.remove();
    load.resolve();
    await expect(mounting).rejects.toThrow("Cannot mount a component on a detached dom node");
    expect(target.innerHTML).toBe("<hr>");
    app.destroy();
  });

  test("a setup error leaves no app behind", async () => {
    class C extends Component {
      static template = xml`<div/>`;
      setup() {
        throw new Error("setup");
      }
    }
    const before = App.apps.size;
    await expect(mount(C, document.createElement("div"))).rejects.toThrow("setup");
    expect(App.apps.size).toBe(before);
  });
});
