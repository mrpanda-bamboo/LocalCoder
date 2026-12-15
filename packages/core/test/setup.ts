import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests never touch the real ~/.localcoder
process.env.LOCALCODER_HOME ??= mkdtempSync(join(tmpdir(), "lc-home-"));
