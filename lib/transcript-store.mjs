import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { resolveInside } from "./offline-assets.mjs";

export const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;
const TRANSCRIPT_ID_PATTERN = /^\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class TranscriptStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TranscriptStoreError";
    this.code = code;
  }
}

function compactTimestamp(date) {
  return date.toISOString().replaceAll(/[-:.]/g, "");
}

function createdAtFromId(id) {
  const stamp = id.slice(0, 19);
  return (
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}` +
    `T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}` +
    `.${stamp.slice(15, 18)}Z`
  );
}

function titleFromText(text) {
  const normalized = text.replaceAll(/\s+/g, " ").trim();
  if (!normalized) return "New voice recording";
  if (normalized.length <= 52) return normalized;
  const shortened = normalized.slice(0, 52);
  const lastSpace = shortened.lastIndexOf(" ");
  return `${shortened.slice(0, lastSpace > 28 ? lastSpace : 52).trim()}...`;
}

function assertTranscriptId(id) {
  if (!TRANSCRIPT_ID_PATTERN.test(id)) {
    throw new TranscriptStoreError("INVALID_ID", "Invalid transcript ID");
  }
}

function assertTranscriptText(text) {
  if (typeof text !== "string") {
    throw new TranscriptStoreError(
      "INVALID_TEXT",
      "Transcript text must be a string",
    );
  }
  if (Buffer.byteLength(text, "utf8") > MAX_TRANSCRIPT_BYTES) {
    throw new TranscriptStoreError(
      "TOO_LARGE",
      `Transcript exceeds ${MAX_TRANSCRIPT_BYTES} bytes`,
    );
  }
}

async function readTextPrefix(filePath) {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export class TranscriptStore {
  constructor(directory) {
    this.directory = resolve(directory);
  }

  transcriptPath(id) {
    assertTranscriptId(id);
    return resolveInside(this.directory, `${id}.txt`);
  }

  async ensureDirectory() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
  }

  async summary(id, text, fileStat) {
    return {
      id,
      title: titleFromText(text),
      preview: text.replaceAll(/\s+/g, " ").trim().slice(0, 120),
      createdAt: createdAtFromId(id),
      updatedAt: fileStat.mtime.toISOString(),
      size: fileStat.size,
    };
  }

  async create() {
    await this.ensureDirectory();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const id = `${compactTimestamp(new Date())}-${randomUUID()}`;
      const filePath = this.transcriptPath(id);
      try {
        await writeFile(filePath, "", { encoding: "utf8", flag: "wx", mode: 0o600 });
        return this.summary(id, "", await stat(filePath));
      } catch (error) {
        if (!(error && typeof error === "object" && error.code === "EEXIST")) {
          throw error;
        }
      }
    }
    throw new TranscriptStoreError(
      "CREATE_FAILED",
      "Could not allocate a transcript file",
    );
  }

  async list(limit = 250) {
    await this.ensureDirectory();
    const entries = await readdir(this.directory, { withFileTypes: true });
    const ids = entries
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith(".txt") &&
          TRANSCRIPT_ID_PATTERN.test(entry.name.slice(0, -4)),
      )
      .map((entry) => entry.name.slice(0, -4))
      .sort()
      .reverse()
      .slice(0, limit);

    const transcripts = await Promise.all(
      ids.map(async (id) => {
        const filePath = this.transcriptPath(id);
        const [text, fileStat] = await Promise.all([
          readTextPrefix(filePath),
          stat(filePath),
        ]);
        return this.summary(id, text, fileStat);
      }),
    );
    return transcripts;
  }

  async read(id) {
    const filePath = this.transcriptPath(id);
    try {
      const [text, fileStat] = await Promise.all([
        readFile(filePath, "utf8"),
        stat(filePath),
      ]);
      return { ...(await this.summary(id, text, fileStat)), text };
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        throw new TranscriptStoreError("NOT_FOUND", "Transcript not found");
      }
      throw error;
    }
  }

  async update(id, text) {
    assertTranscriptText(text);
    const filePath = this.transcriptPath(id);
    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) {
        throw new TranscriptStoreError("NOT_FOUND", "Transcript not found");
      }
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        throw new TranscriptStoreError("NOT_FOUND", "Transcript not found");
      }
      throw error;
    }

    const temporaryPath = resolveInside(
      this.directory,
      `.${id}-${randomUUID()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, text, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
    return this.summary(id, text, await stat(filePath));
  }

  async delete(id) {
    const filePath = this.transcriptPath(id);
    try {
      await unlink(filePath);
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        throw new TranscriptStoreError("NOT_FOUND", "Transcript not found");
      }
      throw error;
    }
  }
}
