import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const i18nDir = resolve("i18n");
const files = readdirSync(i18nDir)
  .filter((name) => name.endsWith(".json"))
  .sort();

type CatalogEntry = string | Record<string, string>;
type Catalog = Record<string, CatalogEntry>;

const enCatalog = JSON.parse(readFileSync(join(i18nDir, "en.json"), "utf8")) as Catalog;
const enKeys = Object.keys(enCatalog).sort();

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/%[1-9]/g)].map((m) => m[0]).sort();
}

describe("i18n catalogs", () => {
  it("ships en.json baseline catalog", () => {
    expect(files).toContain("en.json");
    expect(enKeys.length).toBeGreaterThan(20);
  });

  for (const file of files) {
    it(`${file} matches en.json keys, types, and placeholder slots`, () => {
      const catalog = JSON.parse(readFileSync(join(i18nDir, file), "utf8")) as Catalog;
      expect(Object.keys(catalog).sort()).toEqual(enKeys);
      for (const key of enKeys) {
        const enVal = enCatalog[key];
        const val = catalog[key];
        if (typeof enVal === "string") {
          expect(typeof val).toBe("string");
          expect((val as string).trim().length).toBeGreaterThan(0);
          expect(extractPlaceholders(val as string)).toEqual(extractPlaceholders(enVal));
        } else if (enVal && typeof enVal === "object") {
          expect(typeof val).toBe("object");
          expect(val).not.toBeNull();
          const pluralObj = val as Record<string, string>;
          expect(Object.keys(pluralObj).length).toBeGreaterThan(0);
          const expectedPlaceholders = extractPlaceholders(enVal.other ?? "");
          for (const form of Object.values(pluralObj)) {
            expect(typeof form).toBe("string");
            expect(form.trim().length).toBeGreaterThan(0);
            expect(extractPlaceholders(form)).toEqual(expectedPlaceholders);
          }
        }
      }
    });
  }
});
