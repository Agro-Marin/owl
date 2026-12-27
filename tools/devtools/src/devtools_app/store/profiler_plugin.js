import { Plugin, signal, proxy, toRaw, plugin } from "@odoo/owl";
import { browserInstance } from "../../utils";
import { StorePlugin, evalFunctionInWindow } from "./store";

export class ProfilerPlugin extends Plugin {
  events = signal(proxy([]));
  eventsTree = signal(proxy([]));
  eventsTreeView = signal(true);
  activeRecorder = signal(false);
  traceRenderings = signal(false);
  traceSubscriptions = signal(false);
  subscriptionTracingSupported = signal(true);

  setup() {
    this._store = plugin(StorePlugin);
  }

  buildEventsTree() {
    const tree = [];
    for (const event of this.events()) {
      insertInTree(tree, event);
    }
    this.eventsTree.set(proxy(tree));
  }

  toggleEventAndChildren(event, toggle) {
    if (toggle) {
      expandNodes(event);
    } else {
      foldNodes(event);
    }
  }

  collapseAll() {
    for (let event of this.eventsTree()) {
      event.toggled = false;
    }
  }

  async toggleRecording() {
    this.activeRecorder.set(
      await evalFunctionInWindow(
        "toggleEventsRecording",
        [!this.activeRecorder(), this.events().length],
        this._store.activeFrame()
      )
    );
  }

  clearEventsConsole() {
    this.events.set(proxy([]));
    this.eventsTree.set(proxy([]));
    evalFunctionInWindow("resetEvents", [], this._store.activeFrame());
  }

  _loadEvents(events) {
    if (!Array.isArray(events) || !events.length) {
      return;
    }
    events = [...events].sort((a, b) => a.id - b.id);
    for (const event of events) {
      if (
        !isObjectWithShape(event, {
          type: "string",
          component: "string",
          key: "string",
          path: "object",
          time: "number",
          id: "number",
        }) ||
        !(Array.isArray(event.path) && event.path.every((val) => typeof val === "string"))
      ) {
        return;
      }
      event.origin = null;
      event.toggled = false;
      event.isLast = false;
      if (!event.type.includes("render")) {
        const evts = this.events();
        for (let i = evts.length - 1; i >= 0; i--) {
          if (!evts[i].origin && isPathPrefix(evts[i].path, event.path)) {
            event.origin = toRaw(evts[i]);
            break;
          }
          if (evts[i].origin && isPathPrefix(evts[i].origin.path, event.path)) {
            event.origin = toRaw(evts[i].origin);
            break;
          }
        }
      }
      if (this.eventsTreeView()) {
        insertInTree(this.eventsTree(), event);
      }
      this._addEventSorted(event);
    }
    const evts = this.events();
    evts[evts.length - 1].isLast = true;
  }

  _addEventSorted(item) {
    const evts = this.events();
    let low = 0;
    let high = evts.length;
    while (low < high) {
      let mid = Math.floor((low + high) / 2);
      if (evts[mid].id < item.id) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    evts.splice(low, 0, item);
  }

  async toggleTracing() {
    this.traceRenderings.set(
      await evalFunctionInWindow(
        "toggleTracing",
        [!this.traceRenderings()],
        this._store.activeFrame()
      )
    );
  }

  async refreshSubscriptionTracingSupport(frame) {
    const supported = await evalFunctionInWindow(
      "supportsSubscriptionTracing",
      [],
      frame ?? this._store.activeFrame()
    );
    this.subscriptionTracingSupported.set(supported);
    if (!supported && this.traceSubscriptions()) {
      this.traceSubscriptions.set(false);
    }
  }

  async toggleSubscriptionTracing() {
    this.traceSubscriptions.set(
      await evalFunctionInWindow(
        "toggleSubscriptionTracing",
        [!this.traceSubscriptions()],
        this._store.activeFrame()
      )
    );
  }
}

function isObjectWithShape(obj, shape) {
  if (typeof obj !== "object" || Array.isArray(obj)) {
    return false;
  }
  return Object.keys(shape).every(
    (key) => obj.hasOwnProperty(key) && typeof obj[key] === shape[key]
  );
}

function isPathPrefix(prefix, path) {
  return prefix.length <= path.length && prefix.every((key, i) => key === path[i]);
}

function insertInTree(tree, event) {
  const node = { ...event, children: [], toggled: true, depth: 0 };
  if (!node.origin) {
    tree.push(node);
    return;
  }
  const { path } = node.origin;
  const root = tree.findLast((n) => n.path.length === path.length && isPathPrefix(path, n.path));
  if (!root) {
    return;
  }
  let parent = root;
  for (const key of node.path.slice(path.length, -1)) {
    const child = parent.children.find((c) => c.key === key);
    if (!child) {
      break;
    }
    parent = child;
  }
  node.depth = parent.depth + 1;
  parent.children.push(node);
}

function expandNodes(node) {
  node.toggled = true;
  for (const child of node.children) {
    expandNodes(child);
  }
}

function foldNodes(node) {
  node.toggled = false;
  for (const child of node.children) {
    foldNodes(child);
  }
}
