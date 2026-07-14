import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  formatBytes,
  readOfflineManifest,
  verifyAssets,
} from "../lib/offline-assets.mjs";

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = await readOfflineManifest(rootDirectory);
const modelResult = await verifyAssets(rootDirectory, manifest.assets);
const runtimeResult = await verifyAssets(
  rootDirectory,
  manifest.runtimeAssets,
  { getPath: (asset) => asset.sourcePath },
);

const failures = [...modelResult.failures, ...runtimeResult.failures];

if (process.argv.includes("--dist")) {
  const distDirectory = resolve(rootDirectory, "dist");
  const distResult = await verifyAssets(
    distDirectory,
    manifest.runtimeAssets,
    { getPath: (asset) => asset.servedPath },
  );
  failures.push(...distResult.failures);
}

if (failures.length > 0) {
  console.error("Offline bundle verification failed:");
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exitCode = 1;
} else {
  const assetCount = modelResult.checked + runtimeResult.checked;
  const totalBytes = modelResult.totalBytes + runtimeResult.totalBytes;
  console.log(
    `Verified ${assetCount} offline assets (${formatBytes(totalBytes)}).`,
  );
}

