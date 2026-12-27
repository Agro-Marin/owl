import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { ROOT } from "./workspace.mjs";

async function preview(markdown: string): Promise<HTMLElement> {
  const built = await build({
    entryPoints: [join(ROOT, "tools/playground/src/code_utils.js")],
    bundle: true,
    format: "iife",
    globalName: "codeUtils",
    write: false,
  });
  const { window } = new JSDOM("<!doctype html><head></head><body></body>", {
    url: pathToFileURL(join(ROOT, "tools/playground/index.html")).href,
    runScripts: "dangerously",
    resources: "usable",
  });
  window.eval(built.outputFiles[0].text + "; window.codeUtils = codeUtils;");
  const el = window.document.createElement("div");
  el.append(await (window as any).codeUtils.renderMarkdown(markdown));
  return el;
}

test("a markdown preview shows its html as text: a shared link writes that markdown", async () => {
  const el = await preview("hi <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>");
  expect(el.querySelector("img, script")).toBe(null);
  expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
});

test("a markdown preview keeps web links only", async () => {
  const el = await preview(
    "[web](https://example.com/a) [js](javascript:alert(1)) [entity](javascript&#58;alert(1)) ![data](data:image/svg+xml,x)"
  );
  const links = [...el.querySelectorAll("a, img")].map(
    (link) => link.getAttribute("href") ?? link.getAttribute("src")
  );
  expect(links).toEqual(["https://example.com/a", null, null, null]);
});

test("a markdown preview highlights its code", async () => {
  const el = await preview("# Title\n\n```js\nconst a = 1;\n```\n\n`<b>`");
  expect(el.querySelector("h1")!.textContent).toBe("Title");
  expect(el.querySelector("pre code .hljs-keyword")!.textContent).toBe("const");
  expect(el.querySelector("p code")!.textContent).toBe("<b>");
});
