// Writes dist/installer/latest.yml next to the installer: the file LocalCoder's updater reads.
// Upload both to the update address (a GitHub release, or any folder on a web server).
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";

process.chdir(`${import.meta.dir}/..`);
const { version } = JSON.parse(readFileSync("packages/app/package.json", "utf8"));
const name = `LocalCoder-Setup-${version}.exe`;
const file = `dist/installer/${name}`;
const sha512 = createHash("sha512").update(readFileSync(file)).digest("base64");
const size = statSync(file).size;
writeFileSync(
  "dist/installer/latest.yml",
  [`version: ${version}`, "files:", `  - url: ${name}`, `    sha512: ${sha512}`, `    size: ${size}`, `path: ${name}`, `sha512: ${sha512}`, `size: ${size}`, `releaseDate: '${new Date().toISOString()}'`, ""].join("\n"),
);
console.log(`wrote dist/installer/latest.yml for ${name}`);
