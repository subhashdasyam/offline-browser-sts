import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BaseStreamer,
  VoxtralRealtimeForConditionalGeneration,
  VoxtralRealtimeFeatureExtractor,
  VoxtralRealtimeProcessor,
  type ProgressInfo,
} from "@huggingface/transformers";
import { loadTekkenTokenizer } from "../tekkenTokenizer";
import {
  VoxtralContext,
  type AppStatus,
  type RuntimeInfo,
} from "./VoxtralContext";
import {
  createTranscript as createStoredTranscript,
  listTranscripts as listStoredTranscripts,
  readTranscript as readStoredTranscript,
  removeTranscript as removeStoredTranscript,
  updateTranscript as updateStoredTranscript,
  type TranscriptSummary,
} from "../transcriptStore";

const MODEL_ID = "onnx-community/Voxtral-Mini-4B-Realtime-2602-ONNX";
const SAMPLE_RATE = 16_000;
const MODEL_WEIGHT_BYTES = 2_834_892_288;
const MAX_NEW_TOKENS = 16_384;
const CAPTURE_PROCESSOR_NAME = "capture-processor";

interface NavigatorWithGpu extends Navigator {
  gpu?: {
    requestAdapter(options?: { powerPreference?: string }): Promise<{
      features: ReadonlySet<string>;
    } | null>;
  };
}

interface OfflineHealth {
  mode: string;
  model: {
    ready: boolean;
    id: string;
    dtype: string;
    sampleRate: number;
    totalBytes: number;
  };
}

interface InputFeatures {
  dims: number[];
}

interface ProcessorOutput {
  input_ids: unknown;
  input_features: InputFeatures;
}

interface RuntimeTokenizer {
  all_special_ids: Array<bigint | number>;
  decode(tokens: bigint[], options: { skip_special_tokens: boolean }): string;
}

interface RuntimeProcessor {
  (
    audio: Float32Array,
    options: { is_streaming: boolean; is_first_audio_chunk: boolean },
  ): Promise<ProcessorOutput>;
  num_samples_first_audio_chunk: number;
  num_samples_per_audio_chunk: number;
  num_mel_frames_first_audio_chunk: number;
  audio_length_per_tok: number;
  feature_extractor: {
    config: { hop_length: number; n_fft: number };
  };
  tokenizer: RuntimeTokenizer;
}

interface RuntimeModel {
  generate(options: {
    input_ids: unknown;
    input_features: AsyncGenerator<InputFeatures>;
    max_new_tokens: number;
    do_sample: boolean;
    streamer: BaseStreamer;
  }): Promise<unknown>;
  dispose?: () => Promise<void> | void;
}

class AudioSampleBuffer {
  private storage = new Float32Array(SAMPLE_RATE * 8);
  length = 0;

  append(samples: Float32Array) {
    if (samples.length === 0) return;
    const requiredLength = this.length + samples.length;
    if (requiredLength > this.storage.length) {
      let capacity = this.storage.length;
      while (capacity < requiredLength) capacity *= 2;
      const expanded = new Float32Array(capacity);
      expanded.set(this.storage.subarray(0, this.length));
      this.storage = expanded;
    }
    this.storage.set(samples, this.length);
    this.length = requiredLength;
  }

  view(start = 0, end = this.length) {
    return this.storage.subarray(start, Math.min(end, this.length));
  }

  copy(start: number, end: number) {
    return this.storage.slice(start, Math.min(end, this.length));
  }

  paddedCopy(start: number, targetLength: number) {
    const result = new Float32Array(targetLength);
    result.set(this.view(start, start + targetLength));
    return result;
  }

  reset() {
    this.storage = new Float32Array(SAMPLE_RATE * 8);
    this.length = 0;
  }
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function isOfflineHealth(value: unknown): value is OfflineHealth {
  if (!value || typeof value !== "object") return false;
  const health = value as Partial<OfflineHealth>;
  return (
    health.mode === "air-gapped" &&
    health.model?.ready === true &&
    typeof health.model.id === "string" &&
    typeof health.model.dtype === "string" &&
    typeof health.model.sampleRate === "number" &&
    typeof health.model.totalBytes === "number"
  );
}

export const VoxtralProvider = ({ children }: { children: ReactNode }) => {
  const [status, setStatus] = useState<AppStatus>("checking");
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [loadingMessage, setLoadingMessage] = useState(
    "Checking local runtime",
  );
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [savedTranscripts, setSavedTranscripts] = useState<TranscriptSummary[]>(
    [],
  );
  const [activeTranscriptId, setActiveTranscriptId] = useState<string | null>(
    null,
  );
  const [storageStatus, setStorageStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");

  const modelRef = useRef<RuntimeModel | null>(null);
  const processorRef = useRef<RuntimeProcessor | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const audioBufferRef = useRef(new AudioSampleBuffer());
  const isCapturingRef = useRef(false);
  const finishRequestedRef = useRef(false);
  const abortedRef = useRef(false);
  const lastLevelUpdateRef = useRef(0);
  const activeTranscriptIdRef = useRef<string | null>(null);
  const transcriptTextRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const cleanupCapture = useCallback(() => {
    isCapturingRef.current = false;
    workletNodeRef.current?.disconnect();
    workletNodeRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    void audioContextRef.current?.close();
    audioContextRef.current = null;
    setAudioLevel(0);
  }, []);

  const upsertSavedTranscript = useCallback((summary: TranscriptSummary) => {
    setSavedTranscripts((previous) =>
      [summary, ...previous.filter(({ id }) => id !== summary.id)].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    );
  }, []);

  const replaceTranscript = useCallback((text: string) => {
    transcriptTextRef.current = text;
    setTranscript(text);
  }, []);

  const persistTranscript = useCallback(
    (id: string, text: string) => {
      setStorageStatus("saving");
      const operation = saveChainRef.current.then(async () => {
        const summary = await updateStoredTranscript(id, text);
        upsertSavedTranscript(summary);
        if (
          activeTranscriptIdRef.current === id &&
          transcriptTextRef.current === text
        ) {
          setStorageStatus("saved");
        }
      });
      saveChainRef.current = operation.catch((saveError) => {
        if (activeTranscriptIdRef.current === id) {
          setStorageStatus("error");
          setError(
            getErrorMessage(saveError, "Transcript could not be saved locally"),
          );
        }
      });
      return operation;
    },
    [upsertSavedTranscript],
  );

  const queueTranscriptSave = useCallback(
    (id: string, text: string) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      setStorageStatus("saving");
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistTranscript(id, text);
      }, 450);
    },
    [persistTranscript],
  );

  const flushTranscriptSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const id = activeTranscriptIdRef.current;
    if (!id) return;
    try {
      await persistTranscript(id, transcriptTextRef.current);
    } catch {
      // persistTranscript reports the storage error in application state.
    }
  }, [persistTranscript]);

  const appendTranscriptText = useCallback(
    (text: string) => {
      const nextTranscript = transcriptTextRef.current + text;
      transcriptTextRef.current = nextTranscript;
      setTranscript(nextTranscript);
      const id = activeTranscriptIdRef.current;
      if (id) queueTranscriptSave(id, nextTranscript);
    },
    [queueTranscriptSave],
  );

  const retryRuntimeCheck = useCallback(async () => {
    setStatus("checking");
    setLoadingMessage("Checking local runtime");
    setLoadingProgress(0);
    setError(null);
    setStorageStatus("idle");

    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`Local server health check failed (${response.status})`);
      }
      const health: unknown = await response.json();
      if (!isOfflineHealth(health) || health.model.id !== MODEL_ID) {
        throw new Error("The verified local model bundle is unavailable");
      }
      setSavedTranscripts(await listStoredTranscripts());
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone capture is unavailable in this browser");
      }

      const gpu = (navigator as NavigatorWithGpu).gpu;
      if (!gpu) {
        throw new Error("WebGPU is unavailable in this browser");
      }
      const adapter = await gpu.requestAdapter({
        powerPreference: "high-performance",
      });
      if (!adapter) {
        throw new Error("No WebGPU adapter is available");
      }
      if (!adapter.features.has("shader-f16")) {
        throw new Error("The WebGPU adapter does not support shader-f16");
      }

      setRuntimeInfo({
        modelId: health.model.id,
        modelBytes: health.model.totalBytes,
        dtype: health.model.dtype,
        sampleRate: health.model.sampleRate,
      });
      setLoadingMessage("Local bundle verified");
      setStatus(modelRef.current ? "ready" : "idle");
    } catch (runtimeError) {
      setError(getErrorMessage(runtimeError, "Local runtime check failed"));
      setLoadingMessage("Runtime unavailable");
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    abortedRef.current = false;
    const runtimeCheck = window.setTimeout(() => {
      void retryRuntimeCheck();
    }, 0);
    return () => {
      window.clearTimeout(runtimeCheck);
      abortedRef.current = true;
      finishRequestedRef.current = true;
      void flushTranscriptSave();
      cleanupCapture();
      void modelRef.current?.dispose?.();
    };
  }, [cleanupCapture, flushTranscriptSave, retryRuntimeCheck]);

  const loadModel = useCallback(async () => {
    if (!runtimeInfo || modelRef.current) return;

    setStatus("loading");
    setLoadingProgress(0);
    setLoadingMessage("Reading local model files");
    setError(null);

    let loadedModel: RuntimeModel | null = null;
    try {
      const progressByFile = new Map<string, number>();
      const progressCallback = (info: ProgressInfo) => {
        if (
          info.status !== "progress" ||
          !info.file.endsWith(".onnx_data") ||
          !info.loaded
        ) {
          return;
        }

        progressByFile.set(info.file, info.loaded);
        const loadedBytes = Array.from(progressByFile.values()).reduce(
          (sum, value) => sum + value,
          0,
        );
        setLoadingProgress(
          Math.min(99, (loadedBytes / MODEL_WEIGHT_BYTES) * 100),
        );
      };

      setLoadingMessage("Preparing speech processor");
      const [featureExtractor, tokenizer] = await Promise.all([
        VoxtralRealtimeFeatureExtractor.from_pretrained(MODEL_ID, {
          local_files_only: true,
        }),
        loadTekkenTokenizer(`/models/${MODEL_ID}/tekken.json`),
      ]);
      const processor = new VoxtralRealtimeProcessor(
        {},
        { feature_extractor: featureExtractor, tokenizer },
        "",
      ) as unknown as RuntimeProcessor;

      setLoadingMessage("Reading local model files");
      loadedModel = (await VoxtralRealtimeForConditionalGeneration.from_pretrained(
        MODEL_ID,
        {
          dtype: {
            audio_encoder: "q4f16",
            embed_tokens: "q4f16",
            decoder_model_merged: "q4f16",
          },
          device: "webgpu",
          local_files_only: true,
          progress_callback: progressCallback,
        },
      )) as unknown as RuntimeModel;

      if (abortedRef.current) {
        await loadedModel.dispose?.();
        return;
      }

      modelRef.current = loadedModel;
      processorRef.current = processor;
      setLoadingProgress(100);
      setLoadingMessage("Ready");
      setStatus("ready");
    } catch (modelError) {
      await loadedModel?.dispose?.();
      modelRef.current = null;
      processorRef.current = null;
      setError(getErrorMessage(modelError, "Local model initialization failed"));
      setLoadingMessage("Initialization failed");
      setStatus("error");
    }
  }, [runtimeInfo]);

  const runTranscription = useCallback(
    async (model: RuntimeModel, processor: RuntimeProcessor) => {
      const audio = audioBufferRef.current;
      const firstSampleCount = processor.num_samples_first_audio_chunk;
      await waitUntil(
        () =>
          audio.length >= firstSampleCount || finishRequestedRef.current,
      );

      if (abortedRef.current || audio.length === 0) {
        await flushTranscriptSave();
        cleanupCapture();
        setStatus("ready");
        return;
      }

      const firstAudio =
        audio.length >= firstSampleCount
          ? audio.copy(0, firstSampleCount)
          : audio.paddedCopy(0, firstSampleCount);
      const firstChunkInputs = await processor(firstAudio, {
        is_streaming: true,
        is_first_audio_chunk: true,
      });

      const { hop_length: hopLength, n_fft: fftSize } =
        processor.feature_extractor.config;
      const windowHalf = Math.floor(fftSize / 2);
      const samplesPerToken = processor.audio_length_per_tok * hopLength;

      async function* inputFeaturesGenerator() {
        yield firstChunkInputs.input_features;

        let melFrameIndex = processor.num_mel_frames_first_audio_chunk;
        let startIndex = melFrameIndex * hopLength - windowHalf;

        while (!abortedRef.current) {
          const requiredEnd =
            startIndex + processor.num_samples_per_audio_chunk;
          await waitUntil(
            () =>
              audio.length >= requiredEnd || finishRequestedRef.current,
          );

          const availableSamples = audio.length;
          if (availableSamples <= startIndex) break;

          let chunkAudio: Float32Array;
          if (availableSamples < requiredEnd) {
            if (!finishRequestedRef.current) continue;
            chunkAudio = audio.paddedCopy(
              startIndex,
              processor.num_samples_per_audio_chunk,
            );
          } else {
            let batchEnd = requiredEnd;
            while (batchEnd + samplesPerToken <= availableSamples) {
              batchEnd += samplesPerToken;
            }
            chunkAudio = audio.copy(startIndex, batchEnd);
          }

          const chunkInputs = await processor(chunkAudio, {
            is_streaming: true,
            is_first_audio_chunk: false,
          });
          yield chunkInputs.input_features;

          melFrameIndex += chunkInputs.input_features.dims[2];
          startIndex = melFrameIndex * hopLength - windowHalf;

          if (finishRequestedRef.current && startIndex >= audio.length) break;
        }
      }

      const tokenizer = processor.tokenizer;
      const specialIds = new Set(tokenizer.all_special_ids.map(BigInt));
      let tokenCache: bigint[] = [];
      let printedLength = 0;
      let isPrompt = true;

      const flushDecodedText = () => {
        if (tokenCache.length === 0) return;
        const text = tokenizer.decode(tokenCache, {
          skip_special_tokens: true,
        });
        const printableText = text.slice(printedLength);
        printedLength = text.length;
        if (printableText) {
          appendTranscriptText(printableText);
        }
      };

      const streamer = new (class extends BaseStreamer {
        put(value: bigint[][]) {
          if (abortedRef.current) return;
          if (isPrompt) {
            isPrompt = false;
            return;
          }

          const tokens = value[0];
          if (tokens.length === 1 && specialIds.has(tokens[0])) return;
          tokenCache = tokenCache.concat(tokens);
          flushDecodedText();
        }

        end() {
          if (!abortedRef.current) flushDecodedText();
          tokenCache = [];
          printedLength = 0;
          isPrompt = true;
        }
      })();

      try {
        await model.generate({
          input_ids: firstChunkInputs.input_ids,
          input_features: inputFeaturesGenerator(),
          max_new_tokens: MAX_NEW_TOKENS,
          do_sample: false,
          streamer,
        });
      } catch (transcriptionError) {
        if (!abortedRef.current) {
          setError(
            getErrorMessage(transcriptionError, "Transcription failed"),
          );
        }
      } finally {
        await flushTranscriptSave();
        finishRequestedRef.current = false;
        cleanupCapture();
        if (!abortedRef.current) setStatus("ready");
      }
    },
    [appendTranscriptText, cleanupCapture, flushTranscriptSave],
  );

  const startRecording = useCallback(async () => {
    const model = modelRef.current;
    const processor = processorRef.current;
    if (!model || !processor || isCapturingRef.current) return;

    replaceTranscript("");
    activeTranscriptIdRef.current = null;
    setActiveTranscriptId(null);
    setStorageStatus("idle");
    setError(null);
    audioBufferRef.current.reset();
    isCapturingRef.current = true;
    finishRequestedRef.current = false;
    setStatus("recording");

    try {
      const storedTranscript = await createStoredTranscript();
      activeTranscriptIdRef.current = storedTranscript.id;
      setActiveTranscriptId(storedTranscript.id);
      upsertSavedTranscript(storedTranscript);
      setStorageStatus("saved");
      if (!isCapturingRef.current || finishRequestedRef.current) {
        await flushTranscriptSave();
        finishRequestedRef.current = false;
        cleanupCapture();
        setStatus("ready");
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: true,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: SAMPLE_RATE,
        },
      });
      mediaStreamRef.current = stream;

      const audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
      audioContextRef.current = audioContext;
      await audioContext.resume();

      const sourceNode = audioContext.createMediaStreamSource(stream);
      const silentGainNode = audioContext.createGain();
      silentGainNode.gain.value = 0;

      await audioContext.audioWorklet.addModule("/capture-worklet.js");

      const workletNode = new AudioWorkletNode(
        audioContext,
        CAPTURE_PROCESSOR_NAME,
      );
      workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (!isCapturingRef.current) return;
        const samples = new Float32Array(event.data);
        audioBufferRef.current.append(samples);

        const now = performance.now();
        if (now - lastLevelUpdateRef.current >= 50) {
          let energy = 0;
          for (const sample of samples) energy += sample * sample;
          const rms = Math.sqrt(energy / samples.length);
          setAudioLevel(Math.min(1, rms * 5));
          lastLevelUpdateRef.current = now;
        }
      };

      sourceNode.connect(workletNode);
      workletNode.connect(silentGainNode);
      silentGainNode.connect(audioContext.destination);
      workletNodeRef.current = workletNode;

      await runTranscription(model, processor);
    } catch (recordingError) {
      await flushTranscriptSave();
      setError(getErrorMessage(recordingError, "Microphone capture failed"));
      finishRequestedRef.current = false;
      cleanupCapture();
      setStatus("ready");
    }
  }, [
    cleanupCapture,
    flushTranscriptSave,
    replaceTranscript,
    runTranscription,
    upsertSavedTranscript,
  ]);

  const stopRecording = useCallback(() => {
    if (!isCapturingRef.current) return;
    finishRequestedRef.current = true;
    cleanupCapture();
    setStatus("stopping");
  }, [cleanupCapture]);

  const newSession = useCallback(() => {
    if (isCapturingRef.current || finishRequestedRef.current) return;
    audioBufferRef.current.reset();
    activeTranscriptIdRef.current = null;
    setActiveTranscriptId(null);
    replaceTranscript("");
    setStorageStatus("idle");
    setError(null);
  }, [replaceTranscript]);

  const selectTranscript = useCallback(
    async (id: string) => {
      if (isCapturingRef.current || finishRequestedRef.current) return;
      try {
        const storedTranscript = await readStoredTranscript(id);
        activeTranscriptIdRef.current = id;
        setActiveTranscriptId(id);
        replaceTranscript(storedTranscript.text);
        upsertSavedTranscript(storedTranscript);
        setStorageStatus("saved");
        setError(null);
      } catch (readError) {
        setStorageStatus("error");
        setError(getErrorMessage(readError, "Transcript could not be opened"));
      }
    },
    [replaceTranscript, upsertSavedTranscript],
  );

  const deleteTranscript = useCallback(
    async (id: string) => {
      if (isCapturingRef.current || finishRequestedRef.current) return;
      try {
        await removeStoredTranscript(id);
        setSavedTranscripts((previous) =>
          previous.filter((transcriptItem) => transcriptItem.id !== id),
        );
        if (activeTranscriptIdRef.current === id) {
          activeTranscriptIdRef.current = null;
          setActiveTranscriptId(null);
          replaceTranscript("");
          setStorageStatus("idle");
        }
        setError(null);
      } catch (deleteError) {
        setStorageStatus("error");
        setError(
          getErrorMessage(deleteError, "Transcript could not be deleted"),
        );
      }
    },
    [replaceTranscript],
  );

  return (
    <VoxtralContext.Provider
      value={{
        status,
        loadingProgress,
        loadingMessage,
        transcript,
        error,
        runtimeInfo,
        audioLevel,
        savedTranscripts,
        activeTranscriptId,
        storageStatus,
        loadModel,
        retryRuntimeCheck,
        newSession,
        selectTranscript,
        deleteTranscript,
        startRecording,
        stopRecording,
      }}
    >
      {children}
    </VoxtralContext.Provider>
  );
};

function waitUntil(condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (condition()) {
      resolve();
      return;
    }
    const interval = window.setInterval(() => {
      if (condition()) {
        window.clearInterval(interval);
        resolve();
      }
    }, 40);
  });
}
