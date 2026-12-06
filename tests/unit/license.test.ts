import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec 9.1 WP 20, 5.1, 10 and 11 (2026-12-05): the code is released under the MIT License.
// - `LICENSE` at the root holds the standard MIT License text with the line
//   "Copyright (c) 2026 Martin Strand".
// - `package.json` has `"license": "MIT"`.
// - `README.md` has a "License & credits" section with five items: © 2026 Martin Strand,
//   specification by Martin Strand, code by Claude, MIT License, and a tribute to Snipes
//   (1982, SuperSet Software).
//
// The license text is compared with its words and punctuation, not its line breaks, so it may
// be wrapped differently. The README items are looked for in the section's text with Markdown
// links and emphasis taken out, in any case where a sentence may start with a capital.

const COPYRIGHT = "Copyright (c) 2026 Martin Strand";

const MIT_LICENSE = `MIT License

${COPYRIGHT}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

function words(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function readOrEmpty(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

// The lines of each `## License & credits` heading's section, up to the next heading of the
// same or a higher level.
function creditsSections(): string[][] {
  const sections: string[][] = [];
  let level = 0;
  let current: string[] | undefined;
  for (const line of readFileSync("README.md", "utf8").split("\n")) {
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const headingLevel = heading[1]?.length ?? 0;
      if (current && headingLevel <= level) current = undefined;
      if (heading[2] === "License & credits") {
        level = headingLevel;
        current = [];
        sections.push(current);
        continue;
      }
    }
    current?.push(line);
  }
  return sections;
}

// The section's text as read: Markdown links reduced to their text, emphasis and code marks
// removed, whitespace collapsed.
function plain(lines: string[]): string {
  return words(
    lines
      .join("\n")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]/g, ""),
  );
}

describe("10 License: LICENSE file (WP 20)", () => {
  it("exists at the root", () => {
    expect(existsSync("LICENSE")).toBe(true);
  });

  it("holds the standard MIT License text and nothing else", () => {
    expect(words(readOrEmpty("LICENSE"))).toBe(words(MIT_LICENSE));
  });

  it('has "Copyright (c) 2026 Martin Strand" as a line of its own', () => {
    const lines = readOrEmpty("LICENSE")
      .split("\n")
      .map((line) => line.trim());
    expect(lines).toContain(COPYRIGHT);
  });

  it("starts with the title line MIT License", () => {
    const [first] = readOrEmpty("LICENSE").split("\n");
    expect(first?.trim()).toBe("MIT License");
  });
});

describe("10 License: package.json (WP 20)", () => {
  it('declares "license": "MIT"', () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      license?: unknown;
    };
    expect(pkg.license).toBe("MIT");
  });
});

describe("5.1 README.md: License & credits section (WP 20)", () => {
  it('has exactly one "License & credits" section', () => {
    expect(creditsSections()).toHaveLength(1);
  });

  const section = (): string => plain(creditsSections()[0] ?? []);

  it("credits © 2026 Martin Strand", () => {
    expect(section()).toMatch(/© 2026 Martin Strand/);
  });

  it("says the specification is by Martin Strand", () => {
    expect(section()).toMatch(/specification by Martin Strand/i);
  });

  it("says the code is by Claude", () => {
    expect(section()).toMatch(/code by Claude/i);
  });

  it("names the MIT License", () => {
    expect(section()).toMatch(/MIT License/);
  });

  it("calls the game a tribute to Snipes (1982, SuperSet Software)", () => {
    expect(section()).toMatch(
      /a tribute to Snipes \(1982, SuperSet Software\)/i,
    );
  });
});
