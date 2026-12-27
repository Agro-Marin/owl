import { build, type BuildOptions } from "esbuild";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { PACKAGE_SOURCES, ROOT } from "../workspace.mjs";

const HOOK = readFileSync(
  join(import.meta.dirname, "src/page_scripts/owl_devtools_global_hook.js"),
  "utf8"
);

export async function bundle(contents: string, options: BuildOptions): Promise<string> {
  const built = await build({
    stdin: { contents, resolveDir: ROOT },
    alias: PACKAGE_SOURCES,
    bundle: true,
    ignoreAnnotations: true,
    format: "iife",
    define: { __BUILD_HASH__: '"test"', __BUILD_DATE__: '"test"' },
    write: false,
    ...options,
  });
  return built.outputFiles![0].text;
}

const owlBundle = bundle(
  'import "./packages/owl/src/compiler"; export * from "./packages/owl/src/index";',
  { globalName: "owl" }
);

const TREE = `
  const { Component, computed, mount, props, proxy, signal, xml } = owl;
  class Leaf extends Component {
    static template = xml\`<i t-out="this.props.v"/>\`;
    props = props();
  }
  class Mid extends Component {
    static template = xml\`<Leaf v="1"/><Leaf v="2"/>\`;
    static components = { Leaf };
  }
  class Root extends Component {
    static template = xml\`<b t-out="this.count()"/><Mid/><Leaf v="3"/>\`;
    static components = { Leaf, Mid };
    count = signal(1);
    bare = Object.assign(Object.create(null), { a: 1 });
    broken = computed(() => { throw new Error("boom"); });
  }
  window.mounted = mount(Root, document.body);
`;

export async function page({ record = false } = {}) {
  const dom = new JSDOM("<!doctype html><body></body>", {
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const window = dom.window as any;
  const posted: any[] = [];
  const debugLines: string[] = [];
  window.top.postMessage = (message: any) => posted.push(message);
  window.debugLines = debugLines;
  window.eval(`${await owlBundle};
    window.owl = owl;
    window.$0 = null;
    owl.setDebugSink((channel, message) => debugLines.push(channel + ": " + message));
    owl.setDebug(["error", "lifecycle"]);`);
  window.eval(HOOK);
  window.eval(`const first = new owl.App(); first.destroy();`);
  const hook = window.__OWL__DEVTOOLS_GLOBAL_HOOK__;
  hook.initDevtools();
  if (record) {
    hook.toggleEventsRecording(true, 0);
  }
  window.eval(TREE);
  const root = await window.mounted;
  await Promise.resolve();
  return { window, hook, posted, root, debugLines };
}
