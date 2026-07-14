interface TekkenConfig {
  default_num_special_tokens: number;
  default_vocab_size: number;
}

interface TekkenVocabEntry {
  rank: number;
  token_bytes: string;
}

interface TekkenSpecialToken {
  rank: number;
  token_str: string;
}

export interface TekkenData {
  config: TekkenConfig;
  vocab: TekkenVocabEntry[];
  special_tokens: TekkenSpecialToken[];
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeCompleteUtf8(bytes: Uint8Array) {
  const strictDecoder = new TextDecoder("utf-8", { fatal: true });
  for (let trailingBytes = 0; trailingBytes <= 3; trailingBytes += 1) {
    try {
      return strictDecoder.decode(
        bytes.subarray(0, bytes.length - trailingBytes),
      );
    } catch {
      // A generated token can end partway through a multi-byte character.
    }
  }
  return new TextDecoder().decode(bytes);
}

export class TekkenTokenizer {
  readonly all_special_ids: number[];
  private readonly numSpecialTokens: number;
  private readonly vocabSize: number;
  private readonly tokenBytes: Uint8Array[];
  private readonly specialTokens: string[];

  constructor(data: TekkenData) {
    this.numSpecialTokens = data.config.default_num_special_tokens;
    this.vocabSize = data.config.default_vocab_size;
    const innerVocabSize = this.vocabSize - this.numSpecialTokens;

    if (
      !Number.isInteger(this.numSpecialTokens) ||
      this.numSpecialTokens <= 0 ||
      !Number.isInteger(innerVocabSize) ||
      innerVocabSize <= 0 ||
      data.vocab.length < innerVocabSize ||
      data.special_tokens.length !== this.numSpecialTokens
    ) {
      throw new Error("The bundled Tekken vocabulary is invalid");
    }

    this.all_special_ids = Array.from(
      { length: this.numSpecialTokens },
      (_, index) => index,
    );
    this.specialTokens = data.special_tokens.map((token, index) => {
      if (token.rank !== index) {
        throw new Error(`Unexpected Tekken special-token rank ${token.rank}`);
      }
      return token.token_str;
    });
    this.tokenBytes = data.vocab.slice(0, innerVocabSize).map((token, index) => {
      if (token.rank !== index) {
        throw new Error(`Unexpected Tekken vocabulary rank ${token.rank}`);
      }
      return base64ToBytes(token.token_bytes);
    });
  }

  decode(
    tokens: Array<bigint | number>,
    options: { skip_special_tokens?: boolean } = {},
  ) {
    const output: string[] = [];
    let byteChunks: Uint8Array[] = [];
    let byteLength = 0;

    const flushBytes = () => {
      if (byteLength === 0) return;
      const merged = new Uint8Array(byteLength);
      let offset = 0;
      for (const chunk of byteChunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      output.push(decodeCompleteUtf8(merged));
      byteChunks = [];
      byteLength = 0;
    };

    for (const value of tokens) {
      const tokenId = Number(value);
      if (!Number.isSafeInteger(tokenId) || tokenId < 0 || tokenId >= this.vocabSize) {
        throw new Error(`Tekken token ID is out of range: ${String(value)}`);
      }

      if (tokenId < this.numSpecialTokens) {
        if (!options.skip_special_tokens) {
          flushBytes();
          output.push(this.specialTokens[tokenId]);
        }
        continue;
      }

      const bytes = this.tokenBytes[tokenId - this.numSpecialTokens];
      byteChunks.push(bytes);
      byteLength += bytes.length;
    }

    flushBytes();
    return output.join("");
  }
}

export async function loadTekkenTokenizer(url: string) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Local Tekken vocabulary failed to load (${response.status})`);
  }
  const data = (await response.json()) as TekkenData;
  return new TekkenTokenizer(data);
}
