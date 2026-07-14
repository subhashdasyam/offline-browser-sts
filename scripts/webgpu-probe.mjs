import { chromium } from "playwright-core";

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
  const page = await browser.newPage();
  await page.goto(process.env.APP_URL ?? "http://127.0.0.1:4173");
  const result = await page.evaluate(async () => {
    if (!navigator.gpu) return { available: false };
    const adapter = await navigator.gpu.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter) return { available: false };
    return {
      available: true,
      features: Array.from(adapter.features).sort(),
      info: adapter.info,
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    };
  });

  console.log(JSON.stringify(result, null, 2));
  if (!result.available || !result.features.includes("shader-f16")) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
