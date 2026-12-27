import { loadJS } from "./utils.js";

let markedLoaded = null;
let highlightJsLoaded = null;
let markedHighlightLoaded = null;
let markedConfigured = false;

async function getMarked() {
  if (!markedLoaded) {
    markedLoaded = loadJS("libs/marked.min.js").then(() => {
      return window.marked;
    });
  }
  return markedLoaded;
}

async function getHighlightJS() {
  if (!highlightJsLoaded) {
    highlightJsLoaded = loadJS("libs/highlight.min.js").then(() => {
      return window.hljs;
    });
  }
  return highlightJsLoaded;
}

async function getMarkedHighlight() {
  if (!markedHighlightLoaded) {
    markedHighlightLoaded = loadJS("libs/marked-highlight.min.js").then(() => {
      return window.markedHighlight;
    });
  }
  return markedHighlightLoaded;
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function hasSafeProtocol(url) {
  return (
    URL.canParse(url, window.location.href) &&
    SAFE_PROTOCOLS.has(new URL(url, window.location.href).protocol)
  );
}

function escapeHTML(text) {
  const el = document.createElement("div");
  el.textContent = text;
  return el.innerHTML;
}

async function renderMarkdown(content) {
  const [markedLib, hljs, markedHighlight] = await Promise.all([
    getMarked(),
    getHighlightJS(),
    getMarkedHighlight(),
  ]);
  if (!markedConfigured) {
    markedConfigured = true;
    markedLib.use(
      { renderer: { html: ({ text }) => escapeHTML(text) } },
      markedHighlight.markedHighlight({
        highlight(code, lang) {
          if (lang && hljs.getLanguage(lang)) {
            try {
              return hljs.highlight(code, { language: lang }).value;
            } catch (e) {}
          }
          try {
            return hljs.highlightAuto(code).value;
          } catch (e) {}
          return code;
        },
      })
    );
  }
  const template = document.createElement("template");
  template.innerHTML = markedLib.parse(content);
  for (const [selector, attribute] of [["a", "href"], ["img", "src"]]) {
    for (const el of template.content.querySelectorAll(selector)) {
      if (!hasSafeProtocol(el.getAttribute(attribute))) {
        el.removeAttribute(attribute);
      }
    }
  }
  return template.content;
}

export { renderMarkdown };
