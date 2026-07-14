import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseUrl = process.env.APP_URL ?? "http://127.0.0.1:4173";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--enable-features=Vulkan",
    "--use-angle=vulkan",
    "--no-sandbox",
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests = [];
  const browserErrors = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator(".status-idle").waitFor();
  await page.getByRole("button", { name: "Initialize model" }).click();

  const deadline = Date.now() + 15 * 60 * 1000;
  let lastProgress = "";
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => ({
      status: document.querySelector(".status-badge")?.textContent?.trim(),
      progress: document.querySelector(".load-progress strong")?.textContent,
      error: document.querySelector(".tone-error p")?.textContent,
    }));
    const currentProgress = `${state.status ?? ""} ${state.progress ?? ""}`.trim();
    if (currentProgress && currentProgress !== lastProgress) {
      console.log(currentProgress);
      lastProgress = currentProgress;
    }
    if (state.status?.includes("Ready")) break;
    if (state.status?.includes("Needs attention")) {
      throw new Error(state.error ?? "Model initialization failed");
    }
    await page.waitForTimeout(1000);
  }

  await page.locator(".status-ready").waitFor({ timeout: 1000 });
  await page.screenshot({ path: "/tmp/voxtral-model-ready.png", fullPage: true });

  const remoteRequests = requests.filter((requestUrl) => {
    const url = new URL(requestUrl);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin !== new URL(baseUrl).origin
    );
  });
  const modelRequests = requests.filter((requestUrl) =>
    requestUrl.includes("/models/"),
  );

  assert.deepEqual(remoteRequests, []);
  assert.ok(modelRequests.some((requestUrl) => requestUrl.endsWith(".onnx_data")));
  assert.deepEqual(browserErrors, []);
  console.log(
    `Real model load passed with ${modelRequests.length} local model requests and no remote traffic.`,
  );
} finally {
  await browser.close();
}
