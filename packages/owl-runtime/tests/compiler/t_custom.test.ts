import { Component, mount, xml } from "../../src";
import { makeTestFixture, snapshotEverything } from "../helpers";

let fixture: HTMLElement;

snapshotEverything();

beforeEach(() => {
  fixture = makeTestFixture();
});

describe("t-custom", () => {
  test("can use t-custom directive on a node", async () => {
    const steps: string[] = [];
    class SomeComponent extends Component {
      static template = xml`<div t-custom-plop="this.click" class="my-div"/>`;
      click() {
        steps.push("clicked");
      }
    }
    await mount(SomeComponent, fixture, {
      customDirectives: {
        plop: (node, value) => {
          node.setAttribute("t-on-click", value);
        },
      },
    });
    expect(fixture.innerHTML).toBe(`<div class="my-div"></div>`);
    fixture.querySelector("div")!.click();
    expect(steps).toEqual(["clicked"]);
  });

  test("can use t-custom directive with modifiers on a node", async () => {
    const steps: string[] = [];
    class SomeComponent extends Component {
      static template = xml`<div t-custom-plop.mouse.stop="this.click" class="my-div"/>`;
      click() {
        steps.push("clicked");
      }
    }
    await mount(SomeComponent, fixture, {
      customDirectives: {
        plop: (node, value, modifiers) => {
          node.setAttribute("t-on-click", value);
          for (let mod of modifiers) {
            steps.push(mod);
          }
        },
      },
    });
    expect(fixture.innerHTML).toBe(`<div class="my-div"></div>`);
    fixture.querySelector("div")!.click();
    expect(steps).toEqual(["mouse", "stop", "clicked"]);
  });

  test("a directive in a t-foreach may write the loop's index, first, last and value", async () => {
    class SomeComponent extends Component {
      static template = xml`<t t-foreach="['a', 'b']" t-as="item" t-key="item"><p t-custom-position=""/></t>`;
    }
    await mount(SomeComponent, fixture, {
      customDirectives: {
        position: (node) => {
          node.setAttribute("t-out", "[item_index, item_first, item_last, item_value]");
        },
      },
    });
    expect(fixture.innerHTML).toBe("<p>0,true,false,a</p><p>1,false,true,b</p>");
  });
});
