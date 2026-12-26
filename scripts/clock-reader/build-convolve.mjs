#!/usr/bin/env node
/**
 * Compiles convolve.wat and puts it into src/lib/wallClock/convolve.ts. Only
 * needed after a change to convolve.wat. Get the compiler first, without adding
 * it to the app: npm install --no-save wabt
 */
import { readFile, writeFile } from "node:fs/promises";
import wabt from "wabt";

const here = name => new URL(name, import.meta.url), target = here("../../src/lib/wallClock/convolve.ts");
const compiled = (await wabt()).parseWat("convolve.wat", await readFile(here("convolve.wat"), "utf8"), { simd: true });
compiled.validate({ simd: true });
const code = Buffer.from(compiled.toBinary({}).buffer).toString("base64");
await writeFile(target, (await readFile(target, "utf8")).replace(/(const COMPILED = ")[^"]*"/, `$1${code}"`));
console.log(`${code.length} characters`);
