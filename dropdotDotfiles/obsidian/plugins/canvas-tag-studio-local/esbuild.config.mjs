import esbuild from "esbuild";
import { builtinModules } from "module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

export function buildOptions({ production = false, write = true } = {}) {
  return {
    absWorkingDir: root,
    entryPoints: ["src/main.js"],
    bundle: true,
    external: [
      "obsidian",
      "electron",
      "@codemirror/autocomplete",
      "@codemirror/collab",
      "@codemirror/commands",
      "@codemirror/language",
      "@codemirror/lint",
      "@codemirror/search",
      "@codemirror/state",
      "@codemirror/view",
      "@lezer/common",
      "@lezer/highlight",
      "@lezer/lr",
      ...builtinModules,
    ],
    format: "cjs",
    target: "es2022",
    logLevel: "info",
    define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
    minify: production,
    sourcemap: production ? false : "inline",
    write,
    treeShaking: true,
    outfile: "main.js",
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await esbuild.build(buildOptions({ production: process.argv[2] === "production" })).catch(() => process.exit(1));
}
