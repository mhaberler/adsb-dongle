import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The firmware's decoder (lib/libmodes), compiled with the host's `cc`.
// Skipped where there is no C compiler.
const LIB = join(import.meta.dir, "../../lib/libmodes");
const HAS_CC = spawnSync("cc", ["--version"]).status === 0;

// 1090 MHz Riddle position frame (38000 ft) as DF17, then the same payload
// as DF18 CF 0/1/2/6 with the CRC redone, then CF 0 with a flipped bit.
const FRAMES = [
  "8D40621D58C382D690C8AC2863A7",
  "9040621D58C382D690C8AC556F52",
  "9140621D58C382D690C8AC0D1E2A",
  "9240621D58C382D690C8ACE58DA2",
  "9640621D58C382D690C8AC7BBC4B",
  "9040621D58C382D691C8AC556F52",
];

describe.skipIf(!HAS_CC)("lib/libmodes (firmware decoder)", () => {
  let out: string[] = [];

  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), "libmodes-"));
    try {
      const exe = join(dir, "host");
      const cc = spawnSync("cc", ["-w", "-I", join(LIB, "include"),
        join(import.meta.dir, "fixtures/libmodes-host.c"), join(LIB, "src/mode-s.c"), "-lm", "-o", exe]);
      if (cc.status !== 0) throw new Error(cc.stderr.toString());
      out = spawnSync(exe, FRAMES).stdout.toString().trim().split("\n");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("ICAO cache holds one address/timestamp pair per entry", () => {
    const [words, entries] = out[0].split(" ").slice(1).map(Number);
    expect(words).toBe(entries * 2);
  });

  test("DF17 and DF18 position frames pass the CRC as 112-bit messages", () => {
    expect(out.slice(1, 6)).toEqual([17, 18, 18, 18, 18].map((df) => `DF${df} crcok=1 bits=112 alt=38000`));
  });

  test("DF18 with a bad CRC is rejected", () => {
    expect(out[6]).toContain("DF18 crcok=0");
  });
});
