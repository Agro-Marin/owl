import { JSDOM } from "jsdom";
import { hookAsString } from "./hook_as_string.mjs";
import { ROOT } from "../workspace.mjs";
import { bundle, page } from "./page";

const panelBundle = bundle(
  `export { PluginManager } from "@odoo/owl";
   export { StorePlugin } from "./tools/devtools/src/devtools_app/store/store";
   export { ComponentsPlugin } from "./tools/devtools/src/devtools_app/store/components_plugin";
   export { ProfilerPlugin } from "./tools/devtools/src/devtools_app/store/profiler_plugin";
   export { TimelinePlugin } from "./tools/devtools/src/devtools_app/store/timeline_plugin";`,
  {
    globalName: "panel",
    plugins: [hookAsString],
    alias: { "@odoo/owl": `${ROOT}/packages/owl-core/src/index.ts` },
  }
);

const panels: any[] = [];

async function panel(storage: Record<string, any> = {}) {
  const inspected = await page();
  const evaluated: string[] = [];
  const window = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" })
    .window as any;
  const listener = { addListener() {} };
  window.chrome = {
    runtime: { sendMessage: async () => ({}), onConnect: listener },
    windows: { getLastFocused: async () => ({ tabs: [{ id: 1, active: true }] }) },
    storage: {
      local: {
        get: async () => structuredClone(storage),
        set: async (values: any) => Object.assign(storage, JSON.parse(JSON.stringify(values))),
      },
    },
    devtools: {
      panels: { themeName: "default" },
      inspectedWindow: {
        eval(code: string, options: any, callback = options) {
          evaluated.push(code);
          let result;
          try {
            result = inspected.window.eval(code);
          } catch (error) {
            callback(undefined, { value: String(error) });
            return;
          }
          callback(result === undefined ? undefined : JSON.parse(JSON.stringify(result)));
        },
      },
    },
  };
  window.eval(`${await panelBundle}; window.panel = panel;`);
  const { PluginManager, ...plugins } = window.panel;
  const manager = new PluginManager({});
  manager.startPlugins([plugins.StorePlugin]);
  await manager.ready;
  panels.push({ manager, window });
  const get = (name: string) => manager.getPlugin(plugins[name]);
  await vi.waitFor(() => expect(get("ComponentsPlugin").apps().length).toBe(1));
  return {
    evaluated,
    inspected,
    storage,
    store: get("StorePlugin"),
    components: get("ComponentsPlugin"),
    profiler: get("ProfilerPlugin"),
    timeline: get("TimelinePlugin"),
  };
}

afterEach(() => {
  for (const { manager, window } of panels.splice(0)) {
    manager.destroy();
    window.close();
  }
});

const countPath = (field: string) => [
  "0",
  "0",
  { type: "item", value: "component" },
  { type: "item", value: field, childIndex: 0 },
];

function event(type: string, id: number, path: string[]) {
  return { type, component: "C", key: path.at(-1), path, time: 0, id };
}

test("the observed variables left after one is removed are read back by the next panel", async () => {
  const { components, storage } = await panel();
  await components.observeVariable(countPath("count"));
  await components.observeVariable(countPath("bare"));
  components.clearObservedVariable(0);
  await vi.waitFor(() => expect(storage.observedVariables).toHaveLength(1));
  expect(storage.observedVariables[0].at(-1)).toMatchObject({ value: "bare" });
  const next = await panel(storage);
  await vi.waitFor(() => {
    const [observed] = next.components.observedVariables();
    expect(observed).toMatchObject({ name: "bare", visible: true });
  });
});

test("a variable cleared while its value is being read stays cleared", async () => {
  const { components } = await panel();
  await components.observeVariable(countPath("count"));
  const read = components.refreshObservedVariables();
  components.clearObservedVariable(0);
  await read;
  expect(components.observedVariables()).toHaveLength(0);
});

test("a page without the hook yet keeps the observed variables for the next read", async () => {
  const { components, inspected } = await panel();
  await components.observeVariable(countPath("count"));
  const hook = inspected.window.__OWL__DEVTOOLS_GLOBAL_HOOK__;
  inspected.window.__OWL__DEVTOOLS_GLOBAL_HOOK__ = undefined;
  await components.refreshObservedVariables();
  expect(components.observedVariables()).toHaveLength(1);
  inspected.window.__OWL__DEVTOOLS_GLOBAL_HOOK__ = hook;
  await components.refreshObservedVariables();
  expect(components.observedVariables()[0]).toMatchObject({ name: "count", visible: true });
});

test("observed variables an earlier version saved whole are read by their path", async () => {
  const saved = { path: countPath("count"), name: "count", visible: true };
  const { components } = await panel({ observedVariables: [saved] });
  expect(components.observedVariables()[0].path.at(-1).value).toBe("count");
});

test("an event belongs to the render whose path starts its own, not to one that holds it", async () => {
  const { profiler } = await panel();
  profiler._loadEvents([
    event("render", 0, ["0", "0", "a"]),
    event("render", 1, ["0", "a"]),
    event("create", 2, ["0", "0", "a", "b"]),
  ]);
  const tree = profiler.eventsTree();
  expect(tree.map((node: any) => node.children.length)).toEqual([1, 0]);
  expect(tree[0].children[0].depth).toBe(1);
});

test("the events tree is built again with an event whose parent was not recorded", async () => {
  const { profiler } = await panel();
  profiler._loadEvents([
    event("render", 0, ["0", "0"]),
    event("create", 1, ["0", "0", "unrecorded", "leaf"]),
  ]);
  profiler.buildEventsTree();
  expect(profiler.eventsTree()[0].children.map((node: any) => node.id)).toEqual([1]);
});

test("an empty batch of events is nothing to load", async () => {
  const { profiler } = await panel();
  profiler._loadEvents([]);
  expect(profiler.events()).toHaveLength(0);
});

test("the timeline keeps the newest events of a batch of any size, and ignores what is not one", async () => {
  const { timeline } = await panel();
  timeline.load(null);
  const batch = Array.from({ length: 150000 }, (_, time) => ({ time, channel: "c", message: "" }));
  timeline.load(batch);
  expect(timeline.events()).toHaveLength(20000);
  expect(timeline.events().at(-1).time).toBe(149999);
});

test("selecting another frame stops the timeline recording in the one left", async () => {
  const { store, timeline, evaluated } = await panel();
  await timeline.toggleRecording();
  expect(timeline.recording()).toBe(true);
  store.selectFrame("top");
  expect(timeline.recording()).toBe(false);
  expect(evaluated.some((code) => code.includes(".stopTimeline("))).toBe(true);
});
