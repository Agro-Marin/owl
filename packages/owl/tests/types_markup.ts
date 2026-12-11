import { markup } from "../src";

declare const str: string;
declare const stringObject: String;

markup`a ${str} b`;
markup(str);
markup(stringObject);
markup(markup("<b>a</b>"));
// @ts-expect-error a number is not a string
markup(1);
// @ts-expect-error an element is not a string
markup(document.createElement("div"));
