import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveInside } from "../lib/offline-assets.mjs";
import {
  MAX_TRANSCRIPT_BYTES,
  TranscriptStore,
  TranscriptStoreError,
} from "../lib/transcript-store.mjs";
import { parseByteRange, SECURITY_HEADERS } from "../server.mjs";
import { TekkenTokenizer } from "../src/tekkenTokenizer.ts";

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("byte ranges support full, bounded, open, and suffix requests", () => {
  assert.equal(parseByteRange(undefined, 1000), null);
  assert.deepEqual(parseByteRange("bytes=10-19", 1000), {
    start: 10,
    end: 19,
  });
  assert.deepEqual(parseByteRange("bytes=990-", 1000), {
    start: 990,
    end: 999,
  });
  assert.deepEqual(parseByteRange("bytes=-25", 1000), {
    start: 975,
    end: 999,
  });
  assert.equal(parseByteRange("bytes=1000-1001", 1000), undefined);
  assert.equal(parseByteRange("bytes=1-2,4-5", 1000), undefined);
});

test("static path resolution rejects traversal and absolute paths", () => {
  assert.throws(() => resolveInside(rootDirectory, "../outside"));
  assert.throws(() => resolveInside(rootDirectory, "/etc/passwd"));
  assert.equal(
    resolveInside(rootDirectory, "dist/index.html"),
    resolve(rootDirectory, "dist/index.html"),
  );
});

test("browser policy allows local connections only", () => {
  const policy = SECURITY_HEADERS["Content-Security-Policy"];
  assert.match(policy, /connect-src 'self'/);
  assert.doesNotMatch(policy, /https?:\/\//);
});

test("default and browser starts use the local Node server", async () => {
  const packageJson = JSON.parse(
    await readFile(resolve(rootDirectory, "package.json"), "utf8"),
  );

  assert.equal(packageJson.scripts.start, "node server.mjs");
  assert.equal(packageJson.scripts["start:browser"], "node server.mjs");
  assert.equal(packageJson.main, undefined);
  assert.equal(packageJson.devDependencies.electron, undefined);
  assert.equal(packageJson.devDependencies["@electron/packager"], undefined);
});

test("transcript store creates one constrained text file per recording", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "voxtral-transcripts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new TranscriptStore(directory);

  const created = await store.create();
  assert.match(created.id, /^\d{8}T\d{9}Z-[0-9a-f-]{36}$/);
  assert.equal(created.title, "New voice recording");
  assert.equal(await readFile(store.transcriptPath(created.id), "utf8"), "");

  const text = "The quick brown fox jumps over the lazy dog.";
  const updated = await store.update(created.id, text);
  assert.equal(updated.title, text);
  assert.equal((await store.read(created.id)).text, text);
  assert.deepEqual((await store.list()).map(({ id }) => id), [created.id]);

  assert.throws(
    () => store.transcriptPath("../../outside"),
    (error) =>
      error instanceof TranscriptStoreError && error.code === "INVALID_ID",
  );
  await assert.rejects(
    store.update(created.id, "x".repeat(MAX_TRANSCRIPT_BYTES + 1)),
    (error) =>
      error instanceof TranscriptStoreError && error.code === "TOO_LARGE",
  );

  await store.delete(created.id);
  assert.deepEqual(await store.list(), []);
  await assert.rejects(
    store.read(created.id),
    (error) =>
      error instanceof TranscriptStoreError && error.code === "NOT_FOUND",
  );
});

test("Tekken decoding applies the special-token offset and preserves split UTF-8", () => {
  const tokenizer = new TekkenTokenizer({
    config: { default_num_special_tokens: 2, default_vocab_size: 4 },
    special_tokens: [
      { rank: 0, token_str: "<unk>" },
      { rank: 1, token_str: "<s>" },
    ],
    vocab: [
      { rank: 0, token_bytes: "ww==" },
      { rank: 1, token_bytes: "qQ==" },
    ],
  });

  assert.deepEqual(tokenizer.all_special_ids, [0, 1]);
  assert.equal(tokenizer.decode([2n], { skip_special_tokens: true }), "");
  assert.equal(tokenizer.decode([2n, 3n], { skip_special_tokens: true }), "é");
  assert.equal(tokenizer.decode([1n, 2n, 3n]), "<s>é");
  assert.throws(() => tokenizer.decode([4n]));
});

test("offline manifest is pinned, complete, and internally consistent", async () => {
  const manifest = JSON.parse(
    await readFile(resolve(rootDirectory, "offline-manifest.json"), "utf8"),
  );
  const paths = manifest.assets.map((asset) => asset.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.equal(manifest.model.revision.length, 40);
  assert.equal(manifest.model.dtype, "q4f16");
  assert.equal(
    manifest.assets.reduce((total, asset) => total + asset.size, 0),
    manifest.model.totalBytes,
  );
  assert.equal(
    paths.filter((assetPath) => assetPath.endsWith(".onnx_data")).length,
    3,
  );
});
