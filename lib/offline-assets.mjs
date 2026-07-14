import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

export async function readOfflineManifest(rootDirectory) {
  const manifestPath = resolve(rootDirectory, "offline-manifest.json");
  return JSON.parse(await readFile(manifestPath, "utf8"));
}

export function resolveInside(rootDirectory, assetPath) {
  if (isAbsolute(assetPath)) {
    throw new Error(`Absolute asset paths are not allowed: ${assetPath}`);
  }

  const root = resolve(rootDirectory);
  const candidate = resolve(root, assetPath);
  const relativePath = relative(root, candidate);

  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new Error(`Asset path escapes its root: ${assetPath}`);
  }

  return candidate;
}

async function sha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function verifyAssets(rootDirectory, assets, options = {}) {
  const getPath = options.getPath ?? ((asset) => asset.path);
  const verifyHashes = options.verifyHashes ?? true;
  const failures = [];
  let totalBytes = 0;

  for (const asset of assets) {
    const assetPath = getPath(asset);
    const filePath = resolveInside(rootDirectory, assetPath);

    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) {
        failures.push(`${assetPath}: not a file`);
        continue;
      }
      if (fileStat.size !== asset.size) {
        failures.push(
          `${assetPath}: expected ${asset.size} bytes, found ${fileStat.size}`,
        );
        continue;
      }

      if (verifyHashes) {
        const digest = await sha256(filePath);
        if (digest !== asset.sha256) {
          failures.push(`${assetPath}: SHA-256 mismatch`);
          continue;
        }
      }

      totalBytes += fileStat.size;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${assetPath}: ${message}`);
    }
  }

  return {
    ok: failures.length === 0,
    checked: assets.length,
    totalBytes,
    failures,
  };
}

export function formatBytes(bytes) {
  const gibibytes = bytes / 1024 ** 3;
  return `${gibibytes.toFixed(2)} GiB`;
}

