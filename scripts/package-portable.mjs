import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readOfflineManifest, verifyAssets } from "../lib/offline-assets.mjs";

const rootDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)));
const releaseDirectory = resolve(rootDirectory, "release");
const packageJson = JSON.parse(
  await readFile(resolve(rootDirectory, "package.json"), "utf8"),
);
const portableDirectory = resolve(
  releaseDirectory,
  `${packageJson.productName}-node-portable`,
);
const portablePackage = {
  name: `${packageJson.name}-portable`,
  productName: packageJson.productName,
  version: packageJson.version,
  private: true,
  type: "module",
  scripts: {
    start: "node server.mjs",
  },
  engines: {
    node: ">=22.0.0",
  },
};
const portableReadme = `Voxtral Local - Portable Node Release

This same folder works on Windows, Linux, and macOS.

Requirements:
- Node.js 22 or newer
- A Chromium-based browser with WebGPU and shader-f16 support
- A compatible GPU and microphone

Start:
  node server.mjs

Then open http://127.0.0.1:4173 in Chromium. Keep this folder intact because
models/ contains the offline model. No npm install or internet connection is
required at runtime. Each recording is saved automatically as a new text file
inside transcripts/.
`;

await mkdir(portableDirectory, { recursive: true });
await Promise.all(
  [
    "dist",
    "models",
    "lib",
    "server.mjs",
    "offline-manifest.json",
    "package.json",
    "README.txt",
  ].map((entry) =>
    rm(resolve(portableDirectory, entry), { recursive: true, force: true }),
  ),
);
await Promise.all([
  cp(resolve(rootDirectory, "dist"), resolve(portableDirectory, "dist"), {
    recursive: true,
  }),
  cp(resolve(rootDirectory, "models"), resolve(portableDirectory, "models"), {
    recursive: true,
  }),
  cp(resolve(rootDirectory, "lib"), resolve(portableDirectory, "lib"), {
    recursive: true,
  }),
  cp(
    resolve(rootDirectory, "server.mjs"),
    resolve(portableDirectory, "server.mjs"),
  ),
  cp(
    resolve(rootDirectory, "offline-manifest.json"),
    resolve(portableDirectory, "offline-manifest.json"),
  ),
  writeFile(
    resolve(portableDirectory, "package.json"),
    `${JSON.stringify(portablePackage, null, 2)}\n`,
  ),
  writeFile(resolve(portableDirectory, "README.txt"), portableReadme),
]);

const portableManifest = await readOfflineManifest(portableDirectory);
const modelResult = await verifyAssets(
  portableDirectory,
  portableManifest.assets,
);
const runtimeResult = await verifyAssets(
  resolve(portableDirectory, "dist"),
  portableManifest.runtimeAssets,
  { getPath: (asset) => asset.servedPath },
);
const failures = [...modelResult.failures, ...runtimeResult.failures];
if (failures.length > 0) {
  throw new Error(
    `Portable package verification failed:\n${failures.join("\n")}`,
  );
}

await Promise.all([
  stat(resolve(portableDirectory, "dist/index.html")),
  stat(resolve(portableDirectory, "server.mjs")),
  stat(resolve(portableDirectory, "README.txt")),
]);

try {
  await stat(resolve(portableDirectory, "node_modules"));
  throw new Error("Portable package must not contain node_modules.");
} catch (error) {
  if (!(error && typeof error === "object" && error.code === "ENOENT")) {
    throw error;
  }
}

console.log(
  `Portable Node package ready: ${basename(portableDirectory)} ` +
    `(${modelResult.checked} model and ${runtimeResult.checked} runtime files verified)`,
);
