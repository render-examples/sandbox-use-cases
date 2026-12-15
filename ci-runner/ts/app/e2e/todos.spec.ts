import { expect, test } from "@playwright/test";

test("add a todo and mark it done", async ({ page }) => {
  const title = `e2e ${Date.now()}`;
  await page.goto("/");

  await page.getByLabel("New todo").fill(title);
  await page.getByRole("button", { name: "Add" }).click();
  const item = page.getByRole("listitem").filter({ hasText: title });
  await expect(item).toBeVisible();

  await page.getByLabel(`Done: ${title}`).check();
  await expect(item).toHaveClass("done");
});

test("shows a validation error", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("alert")).toHaveText("title is required");
});
