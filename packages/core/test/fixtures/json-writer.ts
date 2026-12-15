// Rewrites one JSON file as fast as it can, for the atomic-write test.
import { writeJson } from "../../src/config";
const [file, until] = [process.argv[2], Date.now() + Number(process.argv[3])];
const big = Array.from({ length: 3000 }, (_, i) => ({ path: `C:\\folder\\${i}`, lastUsed: i }));
let n = 0;
while (Date.now() < until) writeJson(file, { n: n++, big });
