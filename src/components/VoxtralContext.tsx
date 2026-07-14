import { createContext, useContext } from "react";
import type { TranscriptSummary } from "../transcriptStore";

export type AppStatus =
  | "checking"
  | "idle"
  | "loading"
  | "ready"
  | "recording"
  | "stopping"
  | "error";

export interface RuntimeInfo {
  modelId: string;
  modelBytes: number;
  dtype: string;
  sampleRate: number;
}

export interface VoxtralContextType {
  status: AppStatus;
  loadingProgress: number;
  loadingMessage: string;
  transcript: string;
  error: string | null;
  runtimeInfo: RuntimeInfo | null;
  audioLevel: number;
  savedTranscripts: TranscriptSummary[];
  activeTranscriptId: string | null;
  storageStatus: "idle" | "saving" | "saved" | "error";
  loadModel: () => void;
  retryRuntimeCheck: () => void;
  newSession: () => void;
  selectTranscript: (id: string) => Promise<void>;
  deleteTranscript: (id: string) => Promise<void>;
  startRecording: () => void;
  stopRecording: () => void;
}

export const VoxtralContext = createContext<VoxtralContextType | undefined>(
  undefined,
);

export const useVoxtral = () => {
  const context = useContext(VoxtralContext);
  if (context === undefined) {
    throw new Error("useVoxtral must be used within a VoxtralProvider");
  }
  return context;
};
