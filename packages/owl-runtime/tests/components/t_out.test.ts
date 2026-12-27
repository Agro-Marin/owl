import { Component, mount, proxy, signal, xml } from "../../src";
import { makeTestFixture, nextTick, snapshotEverything } from "../helpers";

snapshotEverything();

describe("components in t-out", () => {
  let fixture: HTMLElement;

  beforeEach(() => {
    fixture = makeTestFixture();
  });

  test("simple list", async () => {
    class Child extends Component {
      static template = xml`child`;
    }

    class Parent extends Component {
      static template = xml`
                <t t-foreach="[1,2]" t-as="n" t-key="n">
                  <t t-set="blabla">
                    <Child />
                  </t>
                  <t t-out="blabla"/>
                </t>`;
      static components = { Child };
    }

    await mount(Parent, fixture);
    expect(fixture.innerHTML).toBe("childchild");
  });
});

describe("an array changed in place", () => {
  test("is output again by t-out, which reads it in the render", async () => {
    class Test extends Component {
      static template = xml`<b><t t-out="this.list"/></b><i><t t-out="this.signal()"/></i>`;
      list = proxy([1, 2]);
      signal = signal.Array(["a"]);
    }
    const fixture = makeTestFixture();
    const test = await mount(Test, fixture);
    expect(fixture.innerHTML).toBe("<b>1,2</b><i>a</i>");
    test.list.push(3);
    await nextTick();
    expect(fixture.innerHTML).toBe("<b>1,2,3</b><i>a</i>");
    test.signal().push("b");
    await nextTick();
    expect(fixture.innerHTML).toBe("<b>1,2,3</b><i>a,b</i>");
  });

  test("is written again by an attribute, a t-att object and a t-att pair", async () => {
    class Test extends Component {
      static template = xml`
        <b t-att-title="this.list"/><i t-att="{ title: this.list }"/><u t-att="['title', this.list]"/>`;
      list = proxy([1, 2]);
    }
    const fixture = makeTestFixture();
    const test = await mount(Test, fixture);
    test.list.push(3);
    await nextTick();
    expect(fixture.innerHTML).toBe(
      `<b title="1,2,3"></b><i title="1,2,3"></i><u title="1,2,3"></u>`
    );
  });

  test("a flag property given an empty array is set, as any truthy value", async () => {
    class Test extends Component {
      static template = xml`<button t-att-disabled="this.reasons"/>`;
      reasons = [];
    }
    const fixture = makeTestFixture();
    await mount(Test, fixture);
    expect(fixture.querySelector("button")!.disabled).toBe(true);
  });

  test("an option's value is compared with the model as the object it is", async () => {
    class Test extends Component {
      static template = xml`
        <select t-model="this.chosen"><option t-foreach="this.options" t-as="option" t-key="option_index" t-att-value="option"/></select>`;
      options = [{ id: 1 }, { id: 2 }];
      chosen = signal<any>(this.options[1]);
    }
    const fixture = makeTestFixture();
    await mount(Test, fixture);
    expect(fixture.querySelector("select")!.selectedIndex).toBe(1);
  });

  test("a t-set body given to a bare t-att is the string it is, which is refused", async () => {
    class Test extends Component {
      static template = xml`<t t-set="name"><t t-out="this.title"/></t><b t-att="name"/>`;
      title = "title";
    }
    await expect(mount(Test, makeTestFixture())).rejects.toThrow("Invalid t-att value 'title'");
  });

  test("a t-att object's inherited names are written with the names it converts", async () => {
    class Test extends Component {
      static template = xml`<b t-att="this.attrs"/>`;
      attrs = Object.assign(Object.create({ id: "x" }), { title: [1, 2] });
    }
    const fixture = makeTestFixture();
    await mount(Test, fixture);
    expect(fixture.innerHTML).toBe(`<b title="1,2" id="x"></b>`);
  });
});
