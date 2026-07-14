export interface TranscriptSummary {
  id: string;
  title: string;
  preview: string;
  createdAt: string;
  updatedAt: string;
  size: number;
}

export interface StoredTranscript extends TranscriptSummary {
  text: string;
}

interface TranscriptResponse<T> {
  transcript: T;
}

const WRITE_HEADERS = {
  "Content-Type": "application/json",
  "X-Voxtral-Local": "1",
};

async function readResponse<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(body.error ?? `Transcript request failed (${response.status})`);
  }
  return body;
}

export async function listTranscripts(): Promise<TranscriptSummary[]> {
  const response = await fetch("/api/transcripts", { cache: "no-store" });
  const body = await readResponse<{ transcripts: TranscriptSummary[] }>(response);
  return body.transcripts;
}

export async function createTranscript(): Promise<TranscriptSummary> {
  const response = await fetch("/api/transcripts", {
    method: "POST",
    headers: WRITE_HEADERS,
    body: "{}",
  });
  return (await readResponse<TranscriptResponse<TranscriptSummary>>(response))
    .transcript;
}

export async function readTranscript(id: string): Promise<StoredTranscript> {
  const response = await fetch(`/api/transcripts/${encodeURIComponent(id)}`, {
    cache: "no-store",
  });
  return (await readResponse<TranscriptResponse<StoredTranscript>>(response))
    .transcript;
}

export async function updateTranscript(
  id: string,
  text: string,
): Promise<TranscriptSummary> {
  const response = await fetch(`/api/transcripts/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: WRITE_HEADERS,
    body: JSON.stringify({ text }),
  });
  return (await readResponse<TranscriptResponse<TranscriptSummary>>(response))
    .transcript;
}

export async function removeTranscript(id: string): Promise<void> {
  const response = await fetch(`/api/transcripts/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "X-Voxtral-Local": "1" },
  });
  if (!response.ok) {
    const body = (await response.json()) as { error?: string };
    throw new Error(body.error ?? `Transcript delete failed (${response.status})`);
  }
}
