import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseUrl = process.env.APP_URL ?? "http://127.0.0.1:4173";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: true,
  args: ["--disable-gpu-sandbox", "--no-sandbox"],
});
let createdTranscriptId;

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const requests = [];
  const errors = [];
  const failedResponses = [];

  page.on("request", (request) => requests.push(request.url()));
  page.on("response", (response) => {
    if (response.status() >= 400) {
      failedResponses.push(`${response.status()} ${response.url()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", {
      configurable: true,
      value: {
        requestAdapter: async () => ({ features: new Set(["shader-f16"]) }),
      },
    });
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator(".status-idle").waitFor();

  const storageResult = await page.evaluate(async () => {
    const headers = {
      "Content-Type": "application/json",
      "X-Voxtral-Local": "1",
    };
    const createResponse = await fetch("/api/transcripts", {
      method: "POST",
      headers,
      body: "{}",
    });
    const created = await createResponse.json();
    const id = created.transcript.id;
    const text = "Browser smoke transcript saved locally.";
    const updateResponse = await fetch(`/api/transcripts/${id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ text }),
    });
    const readResponse = await fetch(`/api/transcripts/${id}`);
    const listResponse = await fetch("/api/transcripts");
    return {
      createStatus: createResponse.status,
      updateStatus: updateResponse.status,
      readStatus: readResponse.status,
      listStatus: listResponse.status,
      id,
      text,
      stored: (await readResponse.json()).transcript.text,
      listed: (await listResponse.json()).transcripts.some(
        (transcript) => transcript.id === id,
      ),
    };
  });
  createdTranscriptId = storageResult.id;
  assert.equal(storageResult.createStatus, 201);
  assert.equal(storageResult.updateStatus, 200);
  assert.equal(storageResult.readStatus, 200);
  assert.equal(storageResult.listStatus, 200);
  assert.equal(storageResult.stored, storageResult.text);
  assert.equal(storageResult.listed, true);

  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".status-idle").waitFor();
  await page
    .locator(`[data-transcript-id="${createdTranscriptId}"] .history-item`)
    .click();
  await page.locator(".transcript-copy p").waitFor();
  assert.equal(
    (await page.locator(".transcript-copy p").textContent())?.trim(),
    storageResult.text,
  );

  const desktop = await page.evaluate(() => ({
    title: document.title,
    heading: document.querySelector("h1")?.textContent,
    status: document.querySelector(".status-badge")?.textContent?.trim(),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    workspaceHeight: document.querySelector(".workspace")?.clientHeight,
    historyCount: document.querySelectorAll(".history-row").length,
    historyTitle: document.querySelector(".history-item strong")?.textContent,
  }));

  assert.equal(desktop.title, "Voxtral Local");
  assert.equal(desktop.heading, "Voxtral Local");
  assert.match(desktop.status ?? "", /Bundle verified/);
  assert.equal(desktop.scrollWidth, desktop.clientWidth);
  assert.ok((desktop.workspaceHeight ?? 0) > 600);
  assert.ok(desktop.historyCount > 0);
  assert.equal(desktop.historyTitle, storageResult.text);
  await page.screenshot({ path: "/tmp/voxtral-desktop.png", fullPage: true });

  const modelRequests = [];
  await page.route("**/models/**", async (route) => {
    const requestUrl = route.request().url();
    modelRequests.push(requestUrl);
    if (requestUrl.endsWith(".onnx_data")) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  const shardRequest = page.waitForRequest((request) =>
    request.url().endsWith(".onnx_data"),
  );
  await page.getByRole("button", { name: "Initialize model" }).click();
  await shardRequest;
  await page.waitForTimeout(250);
  assert.ok(modelRequests.some((requestUrl) => requestUrl.endsWith("config.json")));
  assert.ok(modelRequests.some((requestUrl) => requestUrl.endsWith(".onnx_data")));
  assert.ok(
    modelRequests.every(
      (requestUrl) => new URL(requestUrl).origin === new URL(baseUrl).origin,
    ),
  );

  await page.unroute("**/models/**");
  errors.length = 0;
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".status-idle").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const mobile = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    railVisibility: getComputedStyle(
      document.querySelector(".history-rail"),
    ).visibility,
    toggleDisplay: getComputedStyle(
      document.querySelector(".history-toggle"),
    ).display,
    captureButtonWidth: document.querySelector(".capture-button")?.clientWidth,
  }));

  assert.equal(mobile.scrollWidth, mobile.clientWidth);
  assert.equal(mobile.railVisibility, "hidden");
  assert.equal(mobile.toggleDisplay, "grid");
  assert.equal(mobile.captureButtonWidth, 58);
  await page.getByRole("button", { name: "Open transcripts" }).click();
  await page.locator(".history-rail.is-open").waitFor();
  await page.waitForTimeout(250);
  const drawer = await page.locator(".history-rail").boundingBox();
  assert.equal(Math.round(drawer?.x ?? -1), 0);
  assert.ok((drawer?.width ?? 0) > 260);
  await page.screenshot({ path: "/tmp/voxtral-mobile.png", fullPage: true });
  await page.locator(".history-close").click();

  const externalRequests = requests.filter((requestUrl) => {
    const url = new URL(requestUrl);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin !== new URL(baseUrl).origin
      : false;
  });
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(failedResponses, []);
  assert.deepEqual(errors, []);

  console.log(
    `Browser smoke passed: ${requests.length} local requests, desktop and mobile layouts valid.`,
  );
} finally {
  if (createdTranscriptId) {
    await fetch(`${baseUrl}/api/transcripts/${createdTranscriptId}`, {
      method: "DELETE",
      headers: { "X-Voxtral-Local": "1" },
    }).catch(() => undefined);
  }
  await browser.close();
}
