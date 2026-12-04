import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { receiptCss } from "../domain/receipt-layout";

export async function renderReceipt(markup: string, format: "pdf" | "png") {
  const fonts = resolve(process.cwd(), "node_modules/@fontsource/noto-sans-sc");
  const style = ["400.css", "600.css"].map((name) => readFileSync(join(fonts, name), "utf8").replaceAll("url(./files/", "url(https://receipt.invalid/"));
  const browser = await chromium.launch({ timeout: 15_000 });
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 1000 }, deviceScaleFactor: 1.5 });
    page.setDefaultTimeout(15_000);
    await page.route("**/*", (route) => route.abort());
    await page.route("https://receipt.invalid/*", async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (!/^noto-sans-sc-[a-z0-9-]+\.(woff2|woff)$/.test(name)) return route.abort();
      await route.fulfill({ body: readFileSync(join(fonts, "files", name)), contentType: name.endsWith(".woff2") ? "font/woff2" : "font/woff",
        headers: { "Access-Control-Allow-Origin": "*" } });
    });
    await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${style.join("\n")}\n${receiptCss}</style>${markup}</html>`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return format === "pdf" ? await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true }) : await page.locator("main").screenshot({ type: "png", animations: "disabled" });
  } finally {
    await browser.close();
  }
}
