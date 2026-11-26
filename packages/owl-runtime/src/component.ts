import type { ComponentNode } from "./component_node";

interface StaticComponentProperties {
  template: string;
  components?: { [componentName: string]: ComponentConstructor };
}

export interface ComponentConstructor extends StaticComponentProperties {
  new (node: ComponentNode): Component;
}

export class Component {
  static template: string = "";

  declare ["constructor"]: ComponentConstructor & { props?: any; [key: string]: any };

  __owl__: ComponentNode;

  constructor(node: ComponentNode) {
    this.__owl__ = node;
  }

  setup() {}
}
