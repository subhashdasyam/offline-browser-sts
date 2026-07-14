import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const baseUrl = process.env.APP_URL ?? "http://127.0.0.1:4173";
const fixturePath = fileURLToPath(
  new URL("../tests/fixtures/transcription-smoke.wav", import.meta.url),
);
const wavBase64 = (await readFile(fixturePath)).toString("base64");
const rootDirectory = fileURLToPath(new URL("..", import.meta.url));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--enable-features=Vulkan",
    "--use-angle=vulkan",
    "--no-sandbox",
  ],
});
let savedTranscriptId;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests = [];
  const browserErrors = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  await page.addInitScript((encodedWav) => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const binary = atob(encodedWav);
        const wav = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
          wav[index] = binary.charCodeAt(index);
        }

        const context = new AudioContext({ sampleRate: 16_000 });
        await context.resume();
        const buffer = await context.decodeAudioData(wav.buffer);
        const source = context.createBufferSource();
        const destination = context.createMediaStreamDestination();
        source.buffer = buffer;
        source.connect(destination);
        source.start();
        window.__voxtralSyntheticAudio = {
          context,
          duration: buffer.duration,
          source,
        };
        return destination.stream;
      },
    });
  }, wavBase64);

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator(".status-idle").waitFor();
  await page.getByRole("button", { name: "Initialize model" }).click();
  await page.waitForFunction(
    () => ["ready", "error"].includes(
      document.querySelector("[data-app-status]")?.dataset.appStatus ?? "",
    ),
    undefined,
    { timeout: 15 * 60 * 1000 },
  );

  let status = await page.locator("[data-app-status]").getAttribute("data-app-status");
  if (status === "error") {
    throw new Error(
      (await page.locator(".tone-error p").textContent()) ??
        "Model initialization failed",
    );
  }

  await page.getByRole("button", { name: "Start new recording" }).click();
  try {
    await page.locator(".status-recording").waitFor({ timeout: 5000 });
  } catch {
    const captureState = await page.evaluate(() => ({
      status: document.querySelector("[data-app-status]")?.dataset.appStatus,
      error:
        document.querySelector(".inline-error")?.textContent?.trim() ??
        document.querySelector(".tone-error p")?.textContent?.trim(),
    }));
    throw new Error(
      `Synthetic capture did not start: ${JSON.stringify(captureState)}`,
    );
  }
  await page.locator(".history-row.is-active").waitFor({ timeout: 5000 });
  savedTranscriptId =
    (await page
      .locator(".history-row.is-active")
      .getAttribute("data-transcript-id")) ?? undefined;
  assert.ok(savedTranscriptId, "Recording did not create a transcript file ID");
  const duration = await page.evaluate(
    () => window.__voxtralSyntheticAudio.duration,
  );
  await page.waitForTimeout(Math.ceil((duration + 0.5) * 1000));
  await page.getByRole("button", { name: "Stop recording" }).click();
  await page.waitForFunction(
    () => ["ready", "error"].includes(
      document.querySelector("[data-app-status]")?.dataset.appStatus ?? "",
    ),
    undefined,
    { timeout: 3 * 60 * 1000 },
  );

  status = await page.locator("[data-app-status]").getAttribute("data-app-status");
  assert.equal(status, "ready");
  await page.locator(".storage-saved").waitFor({ timeout: 5000 });
  const transcript =
    (await page.locator(".transcript-copy p").textContent())?.trim() ?? "";
  const normalizedTranscript = transcript.toLowerCase();
  const expectedWords = [
    "quick",
    "brown",
    "fox",
    "lazy",
    "dog",
    "local",
    "speech",
    "recognition",
    "internet",
  ];
  const matchedWords = expectedWords.filter((word) =>
    normalizedTranscript.includes(word),
  );
  assert.ok(
    matchedWords.length >= 6,
    `Expected at least 6 fixture words, found ${matchedWords.length}: ${transcript}`,
  );

  const storedResponse = await page.evaluate(async (id) => {
    const response = await fetch(`/api/transcripts/${id}`);
    return { status: response.status, body: await response.json() };
  }, savedTranscriptId);
  assert.equal(storedResponse.status, 200);
  assert.equal(storedResponse.body.transcript.text.trim(), transcript);
  assert.equal(
    (
      await readFile(
        resolve(rootDirectory, "transcripts", `${savedTranscriptId}.txt`),
        "utf8",
      )
    ).trim(),
    transcript,
  );

  const appOrigin = new URL(baseUrl).origin;
  const remoteRequests = requests.filter((requestUrl) => {
    const url = new URL(requestUrl);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin !== appOrigin
    );
  });
  assert.deepEqual(remoteRequests, []);
  assert.deepEqual(browserErrors, []);
  await page.screenshot({
    path: "/tmp/voxtral-transcription-smoke.png",
    fullPage: true,
  });
  console.log(`Transcript: ${transcript}`);
  console.log(
    `Transcription smoke passed with ${matchedWords.length}/${expectedWords.length} expected words and no remote traffic.`,
  );
} finally {
  if (savedTranscriptId) {
    await fetch(`${baseUrl}/api/transcripts/${savedTranscriptId}`, {
      method: "DELETE",
      headers: { "X-Voxtral-Local": "1" },
    }).catch(() => undefined);
  }
  await browser.close();
}
