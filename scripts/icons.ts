// Renders packages/app/assets/icon.svg to PNGs and a multi-size .ico (PNG-compressed entries).
import { Resvg } from "@resvg/resvg-js";
import { readFileSync, writeFileSync } from "node:fs";

const dir = "packages/app/assets";
const svg = readFileSync(`${dir}/icon.svg`, "utf8");
const png = (size: number) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();

writeFileSync(`${dir}/icon.png`, png(512));
writeFileSync(`${dir}/tray.png`, png(32));
writeFileSync(`${dir}/tray@2x.png`, png(64));

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(png);
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const e = 6 + i * 16;
  header.writeUInt8(s >= 256 ? 0 : s, e);
  header.writeUInt8(s >= 256 ? 0 : s, e + 1);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
writeFileSync(`${dir}/icon.ico`, Buffer.concat([header, ...images]));
console.log("icons written");
