// Builds standalone executables: dist/lc.exe (terminal CLI) and dist/localcoder-server.exe (desktop/phone server).
import type { BunPlugin } from "bun";

// paths below are relative to the repo root, wherever the script is started from
process.chdir(`${import.meta.dir}/..`);

const stubDevtools: BunPlugin = {
  name: "stub-react-devtools",
  setup(b) {
    // ink only loads react-devtools-core when DEV=true; ship an empty stub instead of the package
    b.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: "react-devtools-core", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export default { initialize() {}, connectToDevTools() {} };", loader: "js" }));
  },
};

const targets = [
  { entry: "packages/cli/src/index.tsx", out: "dist/lc.exe" },
  { entry: "packages/server/src/index.ts", out: "dist/localcoder-server.exe" },
];
const only = process.argv[2];
for (const t of targets) {
  if (only && !t.out.includes(only)) continue;
  const started = performance.now();
  const r = await Bun.build({
    entrypoints: [t.entry],
    compile: { outfile: t.out },
    minify: true,
    sourcemap: "linked",
    plugins: [stubDevtools],
    define: { "process.env.NODE_ENV": '"production"' },
  } as any);
  if (!r.success) {
    console.error(r.logs.join("\n"));
    process.exit(1);
  }
  console.log(`built ${t.out} in ${((performance.now() - started) / 1000).toFixed(1)}s`);
}
