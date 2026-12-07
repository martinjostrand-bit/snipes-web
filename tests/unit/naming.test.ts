import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Spec 1.1 and 9.1 WP 19: the new names. The game is Vermaze 82; the character the player
// plays is the Vermazer, the enemies are Mazerats and their generators nests. Names in code
// follow the table in 1.1, and no identifier, file name or string in `src/` and `tests/` still
// names a hive, a snipe or the player as the character, except where it speaks of the
// original (Snipes, its source, its history and its credit line).
//
// What is checked here, by reading the files:
// - No file name in `src/` or `tests/` contains "hive", "snipe" or "player".
// - In `src/`, no identifier contains "hive", "snipe" or "player", in any case. ("Player"
//   still means the person at the keyboard in prose, so comments are not checked for it.)
// - In `src/`, no string or comment contains "hive" or "snipe", in any case, unless it speaks
//   of the original: a comment line or string that mentions "original", the credit line's
//   "Snipes (1982" or "SuperSet". The old storage prefix `snipes-web` names the old project,
//   not a snipe, and the word "sniper" (as a whole word, in any case) is the start screen's
//   subtitle, "MUTANT SNIPER MAZE RATS" (1.1, 3.1), so both are left out of the check.
// - The renamed modules exist: `nests.ts`, `mazerats.ts` and `vermazer.ts` in `src/core/`,
//   in place of `hives.ts`, `snipes.ts` and `player.ts`.

const OLD = /hive|snipe|player/i;
const OLD_IN_TEXT = /hive|snipe/i;
const SPEAKS_OF_THE_ORIGINAL = /original|Snipes \(1982|SuperSet/i;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(".", path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    );
}

const SRC = filesUnder("src").filter((file) => /\.tsx?$/.test(file));

interface Found {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

// The identifiers, strings and comments of a TypeScript file, each with its line.
function partsOf(file: string): {
  identifiers: Found[];
  strings: Found[];
  comments: Found[];
} {
  const source = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const identifiers: Found[] = [];
  const strings: Found[] = [];
  const comments = new Map<number, Found[]>();
  const lineOf = (pos: number): number =>
    sf.getLineAndCharacterOfPosition(pos).line + 1;
  const comment = (pos: number, end: number): void => {
    if (comments.has(pos)) return;
    // Each line of a comment on its own, so that a line about the original does not excuse
    // the others.
    comments.set(
      pos,
      source
        .slice(pos, end)
        .split("\n")
        .map((text, i) => ({ file, line: lineOf(pos) + i, text })),
    );
  };
  const visit = (node: ts.Node): void => {
    const at = {
      file,
      line: lineOf(node.getStart(sf)),
      text: node.getText(sf),
    };
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      identifiers.push(at);
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isRegularExpressionLiteral(node)
    ) {
      strings.push(at);
    }
    for (const range of ts.getLeadingCommentRanges(source, node.pos) ?? []) {
      comment(range.pos, range.end);
    }
    for (const range of ts.getTrailingCommentRanges(source, node.end) ?? []) {
      comment(range.pos, range.end);
    }
    for (const child of node.getChildren(sf)) {
      if (!ts.isJSDoc(child)) visit(child);
    }
  };
  visit(sf);
  return { identifiers, strings, comments: [...comments.values()].flat() };
}

const show = (found: readonly Found[]): string[] =>
  found.map((f) => `${f.file}:${f.line}: ${f.text.trim()}`);

// A string or comment line that names a hive or a snipe without speaking of the original.
function namesTheOld(found: Found): boolean {
  const text = found.text.replace(/snipes-web|\bsniper\b/gi, "");
  return OLD_IN_TEXT.test(text) && !SPEAKS_OF_THE_ORIGINAL.test(text);
}

describe("1.1 Naming: file names", () => {
  it("no file in src/ or tests/ is named after a hive, a snipe or the player", () => {
    const files = [...filesUnder("src"), ...filesUnder("tests")];
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => OLD.test(path.basename(file)))).toEqual([]);
  });

  it("src/core has nests.ts, mazerats.ts and vermazer.ts in place of hives.ts, snipes.ts and player.ts", () => {
    const core = filesUnder("src/core").map((file) => path.basename(file));
    expect(core).toEqual(
      expect.arrayContaining(["nests.ts", "mazerats.ts", "vermazer.ts"]),
    );
    for (const old of ["hives.ts", "snipes.ts", "player.ts"]) {
      expect(core).not.toContain(old);
    }
  });
});

describe("1.1 Naming: names in src/", () => {
  it("reads every TypeScript file in src/", () => {
    expect(SRC).toEqual(
      expect.arrayContaining([
        "src/main.ts",
        "src/core/state.ts",
        "src/render/view.ts",
        "src/render/sprites.ts",
      ]),
    );
  });

  it("no identifier names a hive, a snipe or the player", () => {
    const found = SRC.flatMap((file) => partsOf(file).identifiers).filter((f) =>
      OLD.test(f.text),
    );
    expect(show(found)).toEqual([]);
  });

  it("no string names a hive or a snipe, except where it speaks of the original", () => {
    const found = SRC.flatMap((file) => partsOf(file).strings).filter(
      namesTheOld,
    );
    expect(show(found)).toEqual([]);
  });

  it("no comment names a hive or a snipe, except where it speaks of the original", () => {
    const found = SRC.flatMap((file) => partsOf(file).comments).filter(
      namesTheOld,
    );
    expect(show(found)).toEqual([]);
  });

  it("the check finds old names where they are, and lets the original's be", () => {
    // A guard on the check itself, on text that is not a file in the project.
    const at = (text: string): Found => ({ file: "x.ts", line: 1, text });
    expect(namesTheOld(at("// the hive spawns"))).toBe(true);
    expect(namesTheOld(at('"Snipes: 4"'))).toBe(true);
    expect(namesTheOld(at("// as the original's small snipes did"))).toBe(
      false,
    );
    expect(
      namesTheOld(at('"A tribute to Snipes (1982, SuperSet Software)"')),
    ).toBe(false);
    expect(namesTheOld(at('"snipes-web.best."'))).toBe(false);
    expect(namesTheOld(at('"MUTANT SNIPER MAZE RATS · v1.2.3"'))).toBe(false);
    expect(namesTheOld(at("// the Mutant Sniper Maze Rats subtitle"))).toBe(
      false,
    );
    expect(namesTheOld(at('"a sniper shoots a snipe"'))).toBe(true);
    expect(namesTheOld(at('"SNIPERS"'))).toBe(true);
    expect(namesTheOld(at('"SNIPES"'))).toBe(true);
    expect(namesTheOld(at("// the nest spawns a Mazerat"))).toBe(false);
  });
});

// Spec 1.1 (Project files) and 9.1 WP 19: `CLAUDE.md`, the agents and skills in `.claude/` and
// the body of `README.md` use the new names too; the GitHub Release title becomes
// "Vermaze 82 X.Y.Z". The README title, the repository and the Cloudflare Worker keep
// `snipes-web` for now, and the original keeps its name (Snipes, capitalised). So these files
// no longer say "Snipes Web", "hive" in any case, or "snipe" in lower case or as "Snipe", except
// in `snipes-web`. ("Player" still means the person at the keyboard, so it is not checked.)
const PROJECT_FILES = [
  "CLAUDE.md",
  ...filesUnder(".claude").filter((file) => file.endsWith(".md")),
];

// The lines of `text` that still use an old name for the game or its characters.
function oldNamesIn(file: string, text: string): string[] {
  return text
    .split("\n")
    .map((line, i) => ({ line, at: `${file}:${i + 1}` }))
    .filter(
      ({ line }) =>
        line.includes("Snipes Web") ||
        /hive/i.test(line) ||
        /\bsnipes?\b(?!-web)/.test(line) ||
        /\bSnipe\b/.test(line),
    )
    .map(({ line, at }) => `${at}: ${line.trim().slice(0, 120)}`);
}

describe("1.1 Naming: project files", () => {
  it("reads CLAUDE.md and the agents and skills in .claude/", () => {
    expect(PROJECT_FILES).toEqual(
      expect.arrayContaining([
        "CLAUDE.md",
        ".claude/agents/developer.md",
        ".claude/agents/test-writer.md",
        ".claude/agents/verifier.md",
        ".claude/agents/spec-reviewer.md",
        ".claude/skills/release/SKILL.md",
        ".claude/skills/implement-wp/SKILL.md",
        ".claude/skills/verify/SKILL.md",
        ".claude/skills/ci-status/SKILL.md",
      ]),
    );
  });

  it("CLAUDE.md and .claude/ use the new names", () => {
    const found = PROJECT_FILES.flatMap((file) =>
      oldNamesIn(file, readFileSync(file, "utf8")),
    );
    expect(found).toEqual([]);
  });

  it('the release skill titles a GitHub Release "Vermaze 82 X.Y.Z"', () => {
    const release = readFileSync(".claude/skills/release/SKILL.md", "utf8");
    expect(release).toContain('--title "Vermaze 82 X.Y.Z"');
    expect(release).not.toContain("Snipes Web X.Y.Z");
  });

  it("the body of README.md uses the new names, under its title", () => {
    const [, ...body] = readFileSync("README.md", "utf8").split("\n");
    expect(body.length).toBeGreaterThan(0);
    expect(oldNamesIn("README.md", body.join("\n"))).toEqual([]);
  });
});
