import { page } from "./page";

function names(children: any[]): string[] {
  return children.map((child) => child.name);
}

test("a component holding a null-prototype object and a computed that throws has details", async () => {
  const { hook, debugLines } = await page();
  expect(debugLines).toContain("lifecycle: setup Root (root)");
  const details = hook.getComponentDetails(["0", "0"]);
  const bare = details.instance.children.find((child: any) => child.name === "bare");
  expect(bare).toMatchObject({ contentType: "object", hasChildren: true, content: "{a: 1}" });
  const broken = details.reactiveValues.children.find((c: any) => c.name === "broken (Computed)");
  expect(broken.content).toBe('"Exception: Error: boom"');
});

test("an app, whose template tables have no prototype, has details", async () => {
  const { hook } = await page();
  const details = hook.getComponentDetails(["0"]);
  expect(details.name).toBe("App 1");
  expect(names(details.instance.children)).toContain("templates");
});

test("the details of a path that is gone are those of the first root, under its own path", async () => {
  const { hook } = await page();
  const details = hook.getComponentDetails(["0", "0", "gone"]);
  expect(details.name).toBe("Root");
  expect(details.path).toEqual(["0", "0"]);
});

test("an unfolded prototype stays unfolded when the details are read again", async () => {
  const { hook } = await page();
  const details = hook.getComponentDetails(["0", "0"]);
  details.instance.children.at(-1).toggled = true;
  const prototype = hook.getComponentDetails(["0", "0"], details).instance.children.at(-1);
  expect(prototype).toMatchObject({ name: "[[Prototype]]", toggled: true });
  expect(names(prototype.children)).toContain("constructor");
});

test("selecting a component highlights its descendants only", async () => {
  const { hook } = await page();
  const [[app]] = hook.getComponentsTree(["0", "0"]);
  const [mid] = app.children[0].children;
  const [[selected]] = hook.getComponentsTree(mid.path);
  const flags = selected.children[0].children.map((child: any) => [
    child.name,
    child.selected,
    child.highlighted,
    child.children.map((leaf: any) => leaf.highlighted),
  ]);
  expect(flags).toEqual([
    ["Mid", true, false, [true, true]],
    ["Leaf", false, false, []],
  ]);
});

test("a recording started before any app is mounted holds the mount, under its final paths", async () => {
  const { hook, posted, root } = await page({ record: true });
  const batches = posted.filter((message) => message.type === "Event").map((m) => m.data);
  expect(batches.length).toBe(1);
  const created = batches[0].map((event: any) => [event.component, event.path.slice(0, 2)]);
  expect(created).toContainEqual(["Root", ["0", "0"]]);
  expect(created).toContainEqual(["Leaf", ["0", "0"]]);
  root.count.set(2);
  await vi.waitFor(() => {
    const last = posted.filter((message) => message.type === "Event").at(-1);
    expect(last.data.map((event: any) => event.component)).toEqual(["Root"]);
  });
  expect(hook.eventsBatch).toEqual([]);
});

test("nothing is sent to the profiler while it does not record", async () => {
  const { posted, root } = await page();
  root.count.set(2);
  await vi.waitFor(() => expect(posted.some((m) => m.type === "Complete")).toBe(true));
  expect(posted.filter((message) => message.type === "Event")).toEqual([]);
});

test("a render keeps the component's own render function", async () => {
  const { hook, root } = await page();
  const renderFn = root.__owl__.renderFn;
  hook.toggleEventsRecording(true, 0);
  root.count.set(2);
  await vi.waitFor(() => expect(root.__owl__.bdom.el ?? true).toBeTruthy());
  await vi.waitFor(() => expect(hook.eventId).toBeGreaterThan(0));
  expect(root.__owl__.renderFn).toBe(renderFn);
});

test("a cross-origin iframe is left out of the frames", async () => {
  const { window, hook } = await page();
  const [own, foreign] = [0, 1].map(() => window.document.createElement("iframe"));
  window.document.body.append(own, foreign);
  Object.defineProperty(foreign, "contentDocument", { value: null });
  expect([...hook.getIFrameUrls()]).toEqual(["about:blank"]);
});

test("a component's name is text in the highlight box", async () => {
  const { window, hook } = await page();
  hook.highlightElements([window.document.querySelector("b")], "<img>");
  const box = window.document.querySelector(".owl-devtools-detailsBox");
  expect(box.querySelector("img")).toBe(null);
  expect(box.textContent).toContain("<img>");
});

test("a message without data is not the hook's", async () => {
  const { window } = await page();
  const errors: string[] = [];
  window.addEventListener("error", (event: any) => errors.push(event.message));
  window.dispatchEvent(new window.MessageEvent("message", { data: null }));
  expect(errors).toEqual([]);
});
