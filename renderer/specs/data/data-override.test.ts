import fs from "node:fs";
import path from "node:path";
import fnv1a from "@sindresorhus/fnv1a";
import { describe, expect, it } from "vitest";
import {
  buildItemIndexes,
  buildStatIndexes,
  normalizeNdjson,
} from "@/assets/data";
import type { StatOrGroup } from "@/assets/data";

// The live data updater rebuilds lookup indexes in memory instead of using the
// .bin files from make-index-files.mjs. Both must stay byte-for-byte identical.
const DATA = path.join(__dirname, "../../public/data/en");
const read = (f: string) => fs.readFileSync(path.join(DATA, f), "utf-8");
const readBin = (f: string) =>
  new Uint32Array(new Uint8Array(fs.readFileSync(path.join(DATA, f))).buffer);

describe("in-memory data indexes (live data updates)", () => {
  it("stat indexes match make-index-files output (incl. 1.0 stat groups)", () => {
    const ndjson = read("stats.ndjson");
    expect(ndjson).toMatch(/"stats": ?\[/);
    const { indexRef, indexMatcher } = buildStatIndexes(ndjson);
    expect(indexRef).toEqual(readBin("stats-ref.index.bin"));
    expect(indexMatcher).toEqual(readBin("stats-matcher.index.bin"));
  });

  it("item indexes match make-index-files output", () => {
    const { indexNames, indexRefNames } = buildItemIndexes(read("items.ndjson"));
    expect(indexNames).toEqual(readBin("items-name.index.bin"));
    expect(indexRefNames).toEqual(readBin("items-ref.index.bin"));
  });

  it("normalized downloads index to the right lines", () => {
    // raw.githubusercontent may serve LF while the bundle is CRLF on Windows.
    const ndjson = normalizeNdjson(read("stats.ndjson"));
    const { indexRef } = buildStatIndexes(ndjson);
    for (let i = 0; i < indexRef.length; i += 2) {
      const start = indexRef[i + 1];
      const line = ndjson.slice(start, ndjson.indexOf("\n", start));
      const statOrGroup = JSON.parse(line) as StatOrGroup;
      const stats = "stats" in statOrGroup ? statOrGroup.stats : [statOrGroup];
      expect(
        stats.some((s) => Number(fnv1a(s.ref, { size: 32 })) === indexRef[i]),
      ).toBe(true);
    }
  });
});

describe("normalizeNdjson", () => {
  it("adds the trailing newline the line scanners rely on", () => {
    expect(normalizeNdjson('{"a":1}\r\n\r\n{"b":2}')).toBe(
      '{"a":1}\n{"b":2}\n',
    );
  });

  it("rejects empty or corrupt downloads", () => {
    expect(() => normalizeNdjson("\n")).toThrow();
    expect(() => normalizeNdjson('{"a":1}\n<html>404</html>')).toThrow();
  });
});
