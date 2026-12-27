import { readFileSync } from "node:fs";

export const hookAsString = {
  name: "hook-as-string",
  setup(build) {
    build.onLoad({ filter: /owl_devtools_global_hook\.js$/ }, (args) => ({
      contents: `export default ${JSON.stringify(readFileSync(args.path, "utf-8"))}`,
      loader: "js",
    }));
  },
};
