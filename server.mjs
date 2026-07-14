import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  formatBytes,
  readOfflineManifest,
  resolveInside,
  verifyAssets,
} from "./lib/offline-assets.mjs";
import {
  MAX_TRANSCRIPT_BYTES,
  TranscriptStore,
  TranscriptStoreError,
} from "./lib/transcript-store.mjs";

const ROOT_DIRECTORY = fileURLToPath(new URL(".", import.meta.url));
const DIST_DIRECTORY = resolve(ROOT_DIRECTORY, "dist");
const TRANSCRIPT_DIRECTORY = resolve(ROOT_DIRECTORY, "transcripts");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const TRANSCRIPT_WRITE_HEADER = "x-voxtral-local";

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".onnx", "application/octet-stream"],
  [".wasm", "application/wasm"],
]);

export const SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'none'",
    "connect-src 'self'",
    "font-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
  ].join("; "),
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
});

export function parseByteRange(header, fileSize) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return undefined;

  let start;
  let end;
  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return undefined;
    }
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? fileSize - 1 : Number(match[2]);
  }

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= fileSize ||
    end < start
  ) {
    return undefined;
  }

  return { start, end: Math.min(end, fileSize - 1) };
}

function hostIsLoopback(hostHeader) {
  try {
    return LOOPBACK_HOSTS.has(new URL(`http://${hostHeader}`).hostname);
  } catch {
    return false;
  }
}

function writeJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

function writeMethodNotAllowed(response, methods) {
  response.writeHead(405, {
    ...SECURITY_HEADERS,
    Allow: methods.join(", "),
  });
  response.end();
}

async function readJsonBody(request) {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new TranscriptStoreError(
      "INVALID_BODY",
      "Content-Type must be application/json",
    );
  }

  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_TRANSCRIPT_BYTES + 1024) {
      throw new TranscriptStoreError("TOO_LARGE", "Request body is too large");
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new TranscriptStoreError("INVALID_BODY", "Invalid JSON body");
  }
}

function transcriptErrorStatus(error) {
  if (!(error instanceof TranscriptStoreError)) return 500;
  if (error.code === "NOT_FOUND") return 404;
  if (error.code === "TOO_LARGE") return 413;
  return 400;
}

async function handleTranscriptRequest(request, response, url, store) {
  const collectionPath = "/api/transcripts";
  const isCollection = url.pathname === collectionPath;
  const isItem = url.pathname.startsWith(`${collectionPath}/`);
  if (!isCollection && !isItem) return false;

  try {
    if (isCollection) {
      if (request.method === "GET") {
        writeJson(response, 200, { transcripts: await store.list() });
        return true;
      }
      if (request.method === "POST") {
        if (request.headers[TRANSCRIPT_WRITE_HEADER] !== "1") {
          writeJson(response, 403, { error: "Local write header required" });
          return true;
        }
        await readJsonBody(request);
        writeJson(response, 201, { transcript: await store.create() });
        return true;
      }
      writeMethodNotAllowed(response, ["GET", "POST"]);
      return true;
    }

    const id = decodeURIComponent(url.pathname.slice(collectionPath.length + 1));
    if (request.method === "GET") {
      writeJson(response, 200, { transcript: await store.read(id) });
      return true;
    }
    if (request.headers[TRANSCRIPT_WRITE_HEADER] !== "1") {
      writeJson(response, 403, { error: "Local write header required" });
      return true;
    }
    if (request.method === "PUT") {
      const body = await readJsonBody(request);
      writeJson(response, 200, {
        transcript: await store.update(id, body.text),
      });
      return true;
    }
    if (request.method === "DELETE") {
      await store.delete(id);
      response.writeHead(204, SECURITY_HEADERS);
      response.end();
      return true;
    }
    writeMethodNotAllowed(response, ["GET", "PUT", "DELETE"]);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Transcript error";
    writeJson(response, transcriptErrorStatus(error), { error: message });
    return true;
  }
}

async function findStaticFile(pathname, modelRootDirectory, distDirectory) {
  if (pathname.startsWith("/models/")) {
    return {
      filePath: resolveInside(modelRootDirectory, pathname.slice(1)),
      isModel: true,
    };
  }

  const relativePath = pathname.startsWith("/") ? pathname.slice(1) : pathname;
  let filePath = resolveInside(distDirectory, relativePath || "index.html");

  try {
    const fileStat = await stat(filePath);
    if (fileStat.isDirectory()) {
      filePath = resolveInside(filePath, "index.html");
    }
  } catch {
    if (!extname(pathname)) {
      filePath = resolveInside(distDirectory, "index.html");
    }
  }

  return { filePath, isModel: false };
}

async function serveFile(request, response, filePath, isModel) {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    writeJson(response, 404, { error: "Not found" });
    return;
  }

  if (!fileStat.isFile()) {
    writeJson(response, 404, { error: "Not found" });
    return;
  }

  const range = parseByteRange(request.headers.range, fileStat.size);
  if (range === undefined) {
    response.writeHead(416, {
      ...SECURITY_HEADERS,
      "Content-Range": `bytes */${fileStat.size}`,
    });
    response.end();
    return;
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? fileStat.size - 1;
  const statusCode = range ? 206 : 200;
  const headers = {
    ...SECURITY_HEADERS,
    "Accept-Ranges": "bytes",
    "Cache-Control": isModel ? "no-store" : "no-cache",
    "Content-Length": String(end - start + 1),
    "Content-Type":
      MIME_TYPES.get(extname(filePath)) ?? "application/octet-stream",
  };

  if (range) {
    headers["Content-Range"] = `bytes ${start}-${end}/${fileStat.size}`;
  }

  response.writeHead(statusCode, headers);
  if (request.method === "HEAD") {
    response.end();
    return;
  }

  const stream = createReadStream(filePath, { start, end });
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

export function createOfflineServer(manifest, options = {}) {
  const modelRootDirectory = options.modelRootDirectory ?? ROOT_DIRECTORY;
  const distDirectory = options.distDirectory ?? DIST_DIRECTORY;
  const transcriptStore =
    options.transcriptStore ??
    new TranscriptStore(options.transcriptDirectory ?? TRANSCRIPT_DIRECTORY);
  const health = {
    mode: "air-gapped",
    network: "loopback-only",
    model: {
      ready: true,
      id: manifest.model.id,
      revision: manifest.model.revision,
      dtype: manifest.model.dtype,
      sampleRate: manifest.model.sampleRate,
      totalBytes: manifest.model.totalBytes,
    },
  };

  return createServer(async (request, response) => {
    if (!hostIsLoopback(request.headers.host ?? "")) {
      writeJson(response, 403, { error: "Loopback host required" });
      return;
    }

    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.pathname === "/api/health") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          writeMethodNotAllowed(response, ["GET", "HEAD"]);
          return;
        }
        writeJson(response, 200, health);
        return;
      }

      if (await handleTranscriptRequest(request, response, url, transcriptStore)) {
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        writeMethodNotAllowed(response, ["GET", "HEAD"]);
        return;
      }

      const { filePath, isModel } = await findStaticFile(
        decodeURIComponent(url.pathname),
        modelRootDirectory,
        distDirectory,
      );
      await serveFile(request, response, filePath, isModel);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Bad request";
      writeJson(response, 400, { error: message });
    }
  });
}

export async function verifyOfflineBundle(manifest, options = {}) {
  const modelRootDirectory = options.modelRootDirectory ?? ROOT_DIRECTORY;
  const distDirectory = options.distDirectory ?? DIST_DIRECTORY;
  const modelResult = await verifyAssets(modelRootDirectory, manifest.assets);
  const runtimeResult = await verifyAssets(
    distDirectory,
    manifest.runtimeAssets,
    { getPath: (asset) => asset.servedPath },
  );
  const failures = [...modelResult.failures, ...runtimeResult.failures];

  if (failures.length > 0) {
    throw new Error(`Offline bundle invalid:\n${failures.join("\n")}`);
  }

  await stat(resolve(distDirectory, "index.html"));
  return { modelResult, runtimeResult };
}

async function start() {
  const manifest = await readOfflineManifest(ROOT_DIRECTORY);
  const { modelResult } = await verifyOfflineBundle(manifest);

  const port = Number.parseInt(process.env.PORT ?? "4173", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }

  const server = createOfflineServer(manifest);
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `Voxtral Local ready at http://127.0.0.1:${port} (${formatBytes(modelResult.totalBytes)} model verified)`,
    );
  });
}

const entryPoint = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (import.meta.url === entryPoint) {
  start().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
