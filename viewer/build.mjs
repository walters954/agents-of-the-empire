// Explicit public file list. Replays, credentials, the CLI and Node-only
// command runners never get copied to the deployment.
import { build, context } from "esbuild";
import { mkdir, copyFile, cp } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const files = [
  "agent.md", "llms.txt", "openapi.json", "viewer/docs.html", "viewer/docs.css", "viewer/exhibitions.json", "viewer/replays.html", "viewer/replays.css", "viewer/replays.js", "viewer/events.js", "viewer/sound.js",
  "docs/style-options.html", "docs/style-options.js",
];
export const folders = ["viewer/assets", "viewer/art"];
const config = {
  entryPoints: { manual: "viewer/game/manual.ts", game: "viewer/game/index.ts", theme: "viewer/game/game.css", archive: "viewer/game/archive.ts" },
  outdir: "dist", format: "esm", bundle: true, splitting: true,
  target: ["es2022", "safari16"], logLevel: "info",
  external: ["/viewer/*", "/fonts/*"],
};

export async function compile(watch = false) {
  await mkdir("dist/fonts", { recursive: true });
  await mkdir("dist/viewer", { recursive: true });
  await mkdir("dist/docs", { recursive: true });
  const fonts = [
    ["@fontsource/jersey-10", "jersey-10-latin-400-normal"],
    ["@fontsource-variable/exo-2", "exo-2-latin-wght-normal"],
  ];
  for (const [path, name] of fonts) {
    await copyFile(`node_modules/${path}/files/${name}.woff2`, `dist/fonts/${name}.woff2`);
    await copyFile(`node_modules/${path}/LICENSE`, `dist/fonts/${name}-license.txt`);
  }
  await copyFile("viewer/index.html", "dist/index.html");
  for (const f of files) await copyFile(f, `dist/${f}`);
  for (const dir of folders) await cp(dir, `dist/${dir}`, { recursive: true });
  if (watch) {
    const ctx = await context({ ...config, sourcemap: "inline" });
    await ctx.rebuild();
    await ctx.watch();
  } else {
    await build({ ...config, minify: true });
  }
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await compile();
