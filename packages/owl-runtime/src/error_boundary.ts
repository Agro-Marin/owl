import { OwlError, signal, untrack } from "@odoo/owl-core";
import { Component } from "./component";
import { onError } from "./lifecycle_hooks";
import { props } from "./props";
import { ownTemplate } from "./template_set";
import { types as t } from "./types";

export class ErrorBoundary extends Component {
  static get template(): string {
    return ownTemplate(ErrorBoundary, "ErrorBoundary").xml`
    <t t-if="this.props.error()">
      <t t-call-slot="fallback"/>
    </t>
    <t t-else="">
      <t t-call-slot="default"/>
    </t>
  `;
  }

  props = props({ error: t.signal().optional(() => signal<any>(null)) });

  setup() {
    onError((e) =>
      untrack(() => {
        if (this.props.error()) {
          throw e;
        }
        this.props.error.set(
          e || new OwlError(`A falsy value was thrown: ${String(e)}`, { cause: e })
        );
      })
    );
  }
}
