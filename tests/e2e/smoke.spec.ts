import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// Spec 9 M0 / WP 02, updated by WP 22: the page shows the title text and version number. From
// WP 22 the page opens on the start screen, which shows the version (3.1), and Space leads to
// the title with the name and version.
// Runs against the local production build, or against BASE_URL (e.g. production) when set.
const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};

test("M0: shows the version on the start screen, and Space leads to the title and version", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");

  await expect(page).toHaveTitle("Vermaze 82");
  await expect(
    page.getByRole("img", { name: `MUTANT SNIPER MAZE RATS · v${version}` }),
  ).toBeVisible();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("img", { name: `Vermaze 82 v${version}` }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
