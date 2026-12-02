import { test, expect } from "@playwright/test";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/hkn_reference.json");

test("video event comment belongs to selected event and survives reload", async ({ page }) => {
  await page.goto("/");
 await page.locator('[data-tab="setup"]').click();
  await page.locator("#continueGameInput").setInputFiles(fixture);
  await page.locator('[data-tab="video"]').click();
  const entries = page.locator("#videoPlaylist [data-event-index]");
  await expect(entries.first()).toBeVisible();
  expect(await entries.count()).toBeGreaterThan(1);
  const firstIndex = await entries.nth(0).getAttribute("data-event-index");
  const secondIndex = await entries.nth(1).getAttribute("data-event-index");
  await entries.nth(0).click();
  const comment = page.locator("#videoTabEventComment");
  await expect(comment).toBeEnabled();
  await comment.fill("Gute Entscheidung im Rückraum");
  // Trainer notes are shared by default unless the trainer explicitly opts out.
  const privateToggle=page.locator("#videoTabCommentPrivate");
  await expect(privateToggle).toBeEnabled();
  await expect(privateToggle).not.toBeChecked();
  await privateToggle.check();
  await expect.poll(()=>page.evaluate(()=>{
    const raw=localStorage.getItem("handballSpielanalyse.session");
    return JSON.parse(raw).state.events.find(e=>e.videoAnnotation?.comment==="Gute Entscheidung im Rückraum")?.teamSpacePrivate?.comment;
  })).toBe(true);
  await expect(page.locator("#videoCommentOverlay")).toBeEmpty();
  await page.locator('#videoPlaylist [data-event-index="' + secondIndex + '"]').click();
  await expect(comment).toHaveValue("");
  await page.locator('#videoPlaylist [data-event-index="' + firstIndex + '"]').click();
  await expect(comment).toHaveValue("Gute Entscheidung im Rückraum");
  await expect.poll(() => page.evaluate((index) => {
    const raw = localStorage.getItem("handballSpielanalyse.session");
    return raw ? JSON.parse(raw).state.events[Number(index)]?.videoAnnotation?.comment : null;
  }, firstIndex)).toBe("Gute Entscheidung im Rückraum");
  await page.reload();
  await page.locator('[data-tab="video"]').click();
  await page.locator('#videoPlaylist [data-event-index="' + firstIndex + '"]').click();
  await expect(page.locator("#videoTabEventComment")).toHaveValue("Gute Entscheidung im Rückraum");
  await expect(page.locator("#videoTabCommentPrivate")).toBeChecked();
  await page.locator("#videoTabCommentPrivate").uncheck();
  await expect(page.locator("#videoTabCommentPrivate")).not.toBeChecked();
});

test("comment filter combines with action filters and follows comment edits", async ({ page }) => {
  const match = JSON.parse(await readFile(fixture, "utf8"));
  const home = { team: "home", half: 1, pId: match.home.players[0].id };
  match.events = [
    { ...home, time: 10, type: "goal", videoAnnotation: { comment: "Guter Wurf" } },
    { ...home, time: 20, type: "goal", videoAnnotation: { comment: "  " }, note: "Nur eine Notiz" },
    { ...home, time: 30, type: "miss", comment: "Alter Kommentar" },
    { ...home, time: 40, type: "goal" }
  ];
  await page.goto("/");
  await page.locator('[data-tab="setup"]').click();
  await page.locator("#continueGameInput").setInputFiles({
    name: "kommentare.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(match))
  });
  await page.locator('[data-tab="video"]').click();
  const events = page.locator("#videoPlaylist [data-event-index]");
  await expect(events).toHaveCount(4);
  await page.locator("#videoCommentFilter").selectOption("with");
  await expect(events).toHaveCount(2);
  await page.locator("#videoTypeFilter").selectOption("goal");
  await expect(events).toHaveCount(1);
  await events.first().click();
  await page.locator("#videoTabEventComment").fill("");
  await expect(events).toHaveCount(0);
  await page.locator("#videoTypeFilter").selectOption("all");
  await expect(events).toHaveCount(1);
  await page.locator("#videoCommentFilter").selectOption("all");
  await expect(events).toHaveCount(4);
});
