import { describe, expect, it } from "vitest";
import { jsonObjectEnd } from "@/web/background/Prices";

// poe.ninja overview lines, as served for a tracked league (nested sparkline)
// and for Standard (flat object, null prices) in PoE2 1.0.
const TRACKED =
  '{"type":"Currency","lines":[{"name":"Exalted Orb","primaryValue":0.006518,"detailsId":"exalted-orb","sparkline":{"totalChange":-79.18,"data":[null,0]}},{"name":"Divine Orb","primaryValue":1}]}';
const STANDARD =
  '{"type":"Currency","lines":[{"name":"Exalted Orb","primaryValue":null,"detailsId":"exalted-orb","id":"exalted","volumePrimaryValue":null},{"name":"Divine Orb","primaryValue":null}]}';

function lineOf(blob: string, name: string) {
  const start = blob.indexOf(`{"name":"${name}","primaryValue":`);
  return JSON.parse(blob.slice(start, jsonObjectEnd(blob, start)));
}

describe("jsonObjectEnd (poe.ninja line extraction)", () => {
  it("extracts a line with a nested object", () => {
    expect(lineOf(TRACKED, "Exalted Orb")).toMatchObject({
      primaryValue: 0.006518,
      sparkline: { totalChange: -79.18 },
    });
  });

  it("extracts a flat line (Standard league, was 'Unexpected non-whitespace character after JSON at position 109')", () => {
    expect(lineOf(STANDARD, "Exalted Orb")).toEqual({
      name: "Exalted Orb",
      primaryValue: null,
      detailsId: "exalted-orb",
      id: "exalted",
      volumePrimaryValue: null,
    });
  });

  it("ignores braces and escaped quotes inside strings", () => {
    const blob = '{"name":"a \\"}}\\" {b}","x":{"y":1}} tail';
    expect(blob.slice(0, jsonObjectEnd(blob, 0))).toBe(
      '{"name":"a \\"}}\\" {b}","x":{"y":1}}',
    );
  });

  it("returns -1 when not at an object or unterminated", () => {
    expect(jsonObjectEnd("abc", 0)).toBe(-1);
    expect(jsonObjectEnd('{"a":1', 0)).toBe(-1);
  });
});
