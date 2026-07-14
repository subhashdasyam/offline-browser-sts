import { env } from "@huggingface/transformers";

const origin = window.location.origin;
const nativeFetch = globalThis.fetch.bind(globalThis);

function toUrl(input: RequestInfo | URL) {
  if (input instanceof Request) return new URL(input.url);
  return new URL(String(input), window.location.href);
}

export function assertLocalResource(input: RequestInfo | URL) {
  const url = toUrl(input);
  if (
    url.origin !== origin &&
    url.protocol !== "blob:" &&
    url.protocol !== "data:"
  ) {
    throw new Error(`External network access blocked: ${url.origin}`);
  }
  return url;
}

const localOnlyFetch: typeof fetch = (input, init) => {
  assertLocalResource(input);
  return nativeFetch(input, init);
};

globalThis.fetch = localOnlyFetch;

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/models/";
env.remoteHost = `${origin}/blocked/`;
env.remotePathTemplate = "{model}/{revision}/";
env.useBrowserCache = false;
env.useFSCache = false;
env.useCustomCache = false;
env.useWasmCache = false;
env.experimental_useCrossOriginStorage = false;
env.fetch = localOnlyFetch;

if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = {
    mjs: `${origin}/wasm/ort-wasm-simd-threaded.asyncify.mjs`,
    wasm: `${origin}/wasm/ort-wasm-simd-threaded.asyncify.wasm`,
  };
}

