import type { VNode } from "./index";
import { characterDataRemove, characterDataSetData, nodeInsertBefore } from "./dom";

class VText {
  text: string;
  parentEl?: HTMLElement | undefined;
  el?: any;

  constructor(text: string | String) {
    this.text = toText(text);
  }

  mount(parent: HTMLElement, afterNode: Node | null) {
    this.parentEl = parent;
    const node = document.createTextNode(this.text);
    nodeInsertBefore.call(parent, node, afterNode);
    this.el = node;
  }

  moveBeforeDOMNode(node: Node | null) {
    nodeInsertBefore.call(this.parentEl, this.el!, node);
  }

  moveBeforeVNode(other: VText | null, afterNode: Node | null) {
    nodeInsertBefore.call(this.parentEl, this.el!, other ? other.el! : afterNode);
  }

  beforeRemove() {}

  remove() {
    characterDataRemove.call(this.el!);
  }

  detachRefs() {}

  firstNode(): Node {
    return this.el!;
  }

  patch(other: VText) {
    const text2 = other.text;
    if (this.text !== text2) {
      characterDataSetData.call(this.el!, text2);
      this.text = text2;
    }
  }

  toString(): string {
    return this.text;
  }
}

export function text(str: string | String): VNode<VText> {
  return new VText(str);
}

export function toText(value: any): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "bigint":
    case "symbol":
      return String(value);
    case "boolean":
      return value ? "true" : "false";
    default:
      return value ? String(value) : "";
  }
}
