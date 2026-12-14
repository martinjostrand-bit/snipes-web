import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Spec 5.5, 9 and 9.1 WP 18: the release of M5. The last work package of a milestone bumps the
// version, M5 to 1.0.0, in `package.json` `version`, the one place it is defined, and adds the
// version's section to `CHANGELOG.md`. The newest release comes first there, as a section whose
// heading starts `## <version>` and names its milestone, such as
// `## 0.5.0 – 2026-11-24 – M4 Game flow`, followed by its list of changes.
//
// Spec 9.1 WP 23: M6 bumps the version to 1.1.0, whose section then comes first. The tests of
// the 1.0.0 release keep checking the 1.0.0 section's contents, but no longer that it is first
// or that `package.json` holds 1.0.0.
//
// Spec 9.1 WP 27: M7 bumps the version to 1.2.0, whose section then comes first. The tests of
// the 1.1.0 release likewise keep checking the 1.1.0 section, but no longer that it is first
// or that `package.json` holds 1.1.0 (6.3 rule 2).
//
// Spec 9.1 WP 30: M8 bumps the version to 1.3.0, whose section then comes first. The tests of
// the 1.2.0 release likewise keep checking the 1.2.0 section, but no longer that it is first
// or that `package.json` holds 1.2.0 (6.3 rule 2).

const RELEASE = "1.0.0";
const M6_RELEASE = "1.1.0";
const M7_RELEASE = "1.2.0";
const M8_RELEASE = "1.3.0";

function packageVersion(): string {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    version: string;
  };
  return pkg.version;
}

// Each release section of the changelog: its heading line and the lines up to the next one.
function changelogSections(): { heading: string; body: string[] }[] {
  const sections: { heading: string; body: string[] }[] = [];
  for (const line of readFileSync("CHANGELOG.md", "utf8").split("\n")) {
    if (line.startsWith("## ")) sections.push({ heading: line, body: [] });
    else sections.at(-1)?.body.push(line);
  }
  return sections;
}

describe("5.5 Versioning: release 1.0.0 after M5", () => {
  it("has a 1.0.0 section in CHANGELOG.md, naming M5", () => {
    const release = changelogSections().find((s) =>
      /^## 1\.0\.0[\s–-]/.test(s.heading),
    );
    expect(release?.heading).toMatch(/\bM5\b/);
  });

  it("lists the release's changes in its section", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${RELEASE}`),
    );
    const items = (release?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(items.length).toBeGreaterThan(0);
  });

  it("has one section for 1.0.0 and keeps the earlier releases after it", () => {
    const headings = changelogSections().map((s) => s.heading);
    expect(headings.filter((h) => h.startsWith(`## ${RELEASE}`))).toHaveLength(
      1,
    );
    const earlier = ["0.5.0", "0.4.0", "0.3.0", "0.2.0", "0.1.0"].map((v) =>
      headings.findIndex((h) => h.startsWith(`## ${v} `)),
    );
    expect(earlier.every((i) => i > 0)).toBe(true);
    expect([...earlier].sort((a, b) => a - b)).toEqual(earlier);
  });

  it("holds the version nowhere else in the page's source", () => {
    // Spec 5.5: package.json is the only place; the build injects it into the page.
    const version = packageVersion();
    const files = [
      "index.html",
      ...readdirSync("src", { recursive: true, encoding: "utf8" })
        .filter((f) => /\.(ts|html|css|json)$/.test(f))
        .map((f) => join("src", f)),
    ];
    const copies = files.filter((f) =>
      readFileSync(f, "utf8").includes(version),
    );
    expect(copies).toEqual([]);
  });
});

// Spec 5.5 and 9.1 WP 16b: WP 16b ships in 1.0.0, as M5 is not yet released. It adds to the
// 1.0.0 section that diagonal shots now step as in the original, and sets the section's date
// to the date of its implementation commit, which cannot be before spec v0.24 (2026-11-26)
// brought the package in. The heading is `## 1.0.0 – <yyyy-mm-dd> – M5 ...`.
describe("5.5 Versioning: WP 16b ships in 1.0.0", () => {
  const release = () =>
    changelogSections().find((s) => s.heading.startsWith(`## ${RELEASE} `));

  it("dates the 1.0.0 section on or after 2026-11-26", () => {
    const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(release()?.heading ?? "")?.[1];
    expect(date).toBeDefined();
    expect(Number.isNaN(Date.parse(date ?? ""))).toBe(false);
    expect((date ?? "") >= "2026-11-26").toBe(true);
  });

  it("lists that diagonal shots now step as in the original", () => {
    const items = (release()?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(
      items.some((line) => /diagonal/i.test(line) && /original/i.test(line)),
    ).toBe(true);
  });
});

// Spec 5.5 and 9.1 WP 16c: WP 16c ships in 1.0.0 too. It adds its changes to the 1.0.0 section,
// among them that shots now move at the original's speed and that snipes now also fire
// straight sideways, up or down at a player nearly in line, and sets the section's date to the
// date of its implementation commit, which cannot be before spec v0.25 (2026-11-30) brought
// the package in.
describe("5.5 Versioning: WP 16c ships in 1.0.0", () => {
  const items = () =>
    (
      changelogSections().find((s) => s.heading.startsWith(`## ${RELEASE} `))
        ?.body ?? []
    ).filter((line) => /^- \S/.test(line));

  it("dates the 1.0.0 section on or after 2026-11-30", () => {
    const heading =
      changelogSections().find((s) => s.heading.startsWith(`## ${RELEASE} `))
        ?.heading ?? "";
    const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(heading)?.[1];
    expect(date).toBeDefined();
    expect(Number.isNaN(Date.parse(date ?? ""))).toBe(false);
    expect((date ?? "") >= "2026-11-30").toBe(true);
  });

  it("lists that shots now move at a new speed", () => {
    expect(
      items().some(
        (line) => /shot/i.test(line) && /36|speed|faster|slower/i.test(line),
      ),
    ).toBe(true);
  });

  it("lists that snipes now aim or fire differently", () => {
    expect(
      items().some(
        (line) =>
          /snipe/i.test(line) && /\b(fire|fires|aim|aims)\b/i.test(line),
      ),
    ).toBe(true);
  });
});

// Spec 5.5 and 9.1 WP 11c: WP 11c ships in 1.0.0 too. It adds the new sprites to the 1.0.0
// section: the player, snipe and ghost redrawn after the original's characters. (It also sets
// the section's date to the date of its implementation commit, which the verifier checks
// against that commit.)
describe("5.5 Versioning: WP 11c ships in 1.0.0", () => {
  const items = () =>
    (
      changelogSections().find((s) => s.heading.startsWith(`## ${RELEASE} `))
        ?.body ?? []
    ).filter((line) => /^- \S/.test(line));

  it("lists the new player, snipe and ghost sprites", () => {
    expect(
      items().some(
        (line) =>
          /player/i.test(line) &&
          /snipe/i.test(line) &&
          /\b(sprites?|redrawn|eyebrows?)\b/i.test(line),
      ),
    ).toBe(true);
  });
});

// Spec 5.5, 9 and 9.1 WP 23: the release of M6. WP 23, the last work package of M6, bumped the
// version to 1.1.0 in `package.json` and added a `CHANGELOG.md` section for 1.1.0 naming M6,
// before the 1.0.0 section and the earlier releases. Since WP 27 the 1.2.0 section comes
// before it (below).
describe("5.5 Versioning: release 1.1.0 after M6", () => {
  it("has a 1.1.0 section in CHANGELOG.md, naming M6", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M6_RELEASE} `),
    );
    expect(release?.heading).toMatch(/\bM6\b/);
  });

  it("lists the release's changes in its section", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M6_RELEASE} `),
    );
    const items = (release?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(items.length).toBeGreaterThan(0);
  });

  it("has one section for 1.1.0, then the 1.0.0 section and the earlier releases after it, in order", () => {
    const headings = changelogSections().map((s) => s.heading);
    expect(
      headings.filter((h) => h.startsWith(`## ${M6_RELEASE}`)),
    ).toHaveLength(1);
    const order = [
      M6_RELEASE,
      RELEASE,
      "0.5.0",
      "0.4.0",
      "0.3.0",
      "0.2.0",
      "0.1.0",
    ].map((v) => headings.findIndex((h) => h.startsWith(`## ${v} `)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

// Spec 5.5, 9 and 9.1 WP 27: the release of M7. WP 27, the last work package of M7, bumped the
// version to 1.2.0 in `package.json` and added a `CHANGELOG.md` section for 1.2.0 naming M7,
// before the 1.1.0 section and the earlier releases. Since WP 30 the 1.3.0 section comes
// before it (below).
describe("5.5 Versioning: release 1.2.0 after M7", () => {
  it("has a 1.2.0 section in CHANGELOG.md, naming M7", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M7_RELEASE} `),
    );
    expect(release?.heading).toMatch(/\bM7\b/);
  });

  it("lists the release's changes in its section", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M7_RELEASE} `),
    );
    const items = (release?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(items.length).toBeGreaterThan(0);
  });

  it("has one section for 1.2.0, then the 1.1.0 and 1.0.0 sections and the earlier releases after it, in order", () => {
    const headings = changelogSections().map((s) => s.heading);
    expect(
      headings.filter((h) => h.startsWith(`## ${M7_RELEASE}`)),
    ).toHaveLength(1);
    const order = [
      M7_RELEASE,
      M6_RELEASE,
      RELEASE,
      "0.5.0",
      "0.4.0",
      "0.3.0",
      "0.2.0",
      "0.1.0",
    ].map((v) => headings.findIndex((h) => h.startsWith(`## ${v} `)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

// Spec 5.5, 9 and 9.1 WP 30: the release of M8. WP 30, the last work package of M8, bumps the
// version to 1.3.0 in `package.json` and adds a `CHANGELOG.md` section for 1.3.0 naming M8,
// first in the file, before the 1.2.0 section and the earlier releases.
describe("5.5 Versioning: release 1.3.0 after M8", () => {
  it("sets package.json version to 1.3.0", () => {
    expect(packageVersion()).toBe(M8_RELEASE);
  });

  it("puts the 1.3.0 section first in CHANGELOG.md, naming M8", () => {
    const [newest] = changelogSections();
    expect(newest?.heading).toMatch(/^## 1\.3\.0[\s–-]/);
    expect(newest?.heading).toMatch(/\bM8\b/);
  });

  it("lists the release's changes in its section", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M8_RELEASE} `),
    );
    const items = (release?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(items.length).toBeGreaterThan(0);
  });

  it("has one section for 1.3.0, then the 1.2.0, 1.1.0 and 1.0.0 sections and the earlier releases after it, in order", () => {
    const headings = changelogSections().map((s) => s.heading);
    expect(
      headings.filter((h) => h.startsWith(`## ${M8_RELEASE}`)),
    ).toHaveLength(1);
    const order = [
      M8_RELEASE,
      M7_RELEASE,
      M6_RELEASE,
      RELEASE,
      "0.5.0",
      "0.4.0",
      "0.3.0",
      "0.2.0",
      "0.1.0",
    ].map((v) => headings.findIndex((h) => h.startsWith(`## ${v} `)));
    expect(order[0]).toBe(0);
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

// Spec 5.5 and 9.1 WP 31: WP 31 ships in 1.3.0. It adds the maze guide's change to the 1.3.0
// section: the guide shows only its doorway line, with no glow on the side walls (3.3).
describe("5.5 Versioning: WP 31 ships in 1.3.0", () => {
  it("lists that the maze guide now shows only its doorway line", () => {
    const release = changelogSections().find((s) =>
      s.heading.startsWith(`## ${M8_RELEASE} `),
    );
    const items = (release?.body ?? []).filter((line) => /^- \S/.test(line));
    expect(
      items.some((line) => /\bguide\b/i.test(line) && /doorway/i.test(line)),
    ).toBe(true);
  });
});

// Spec 5.5 and 9.1 WP 32: WP 32 ships in 1.3.0. It adds the air puffs behind a Mazerat's shot
// (3) to the 1.3.0 section, its `?preview=effects` line included, which then names the puffs
// too (4.3). (It also sets the section's date to the date of its implementation commit, which
// the verifier checks against that commit.)
describe("5.5 Versioning: WP 32 ships in 1.3.0", () => {
  const items = () =>
    (
      changelogSections().find((s) => s.heading.startsWith(`## ${M8_RELEASE} `))
        ?.body ?? []
    ).filter((line) => /^- \S/.test(line));

  it("lists the air puffs behind a Mazerat's shot", () => {
    expect(
      items().some(
        (line) =>
          /\bpuffs?\b/i.test(line) &&
          /\bMazerat/i.test(line) &&
          /\bshots?\b/i.test(line),
      ),
    ).toBe(true);
  });

  it("names the puffs in its `?preview=effects` line", () => {
    expect(
      items().some(
        (line) => line.includes("?preview=effects") && /\bpuffs?\b/i.test(line),
      ),
    ).toBe(true);
  });
});
