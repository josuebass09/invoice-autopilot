// Injected by esbuild (--inject) ONLY when deploying to AWS Emulator (cdk deploy -c emulator=true).
// esbuild rewrites every free reference to these globals in the bundle (including inside the
// AWS SDK for JavaScript v3) to the exports below. The emulator's Lambda runtime is Node-compatible
// but not Node.js itself, and lacks a few web-platform APIs that SDK v3 uses. On real Lambda
// runtimes the native implementations are returned unchanged.
import * as streams from 'web-streams-polyfill';

// The Bedrock Runtime client references TransformStream when it loads.
export const TransformStream = globalThis.TransformStream ?? streams.TransformStream;
export const ReadableStream = globalThis.ReadableStream ?? streams.ReadableStream;
export const WritableStream = globalThis.WritableStream ?? streams.WritableStream;

// The SDK's JSON serializer writes lists with TextEncoder.prototype.encodeInto.
const NativeTextEncoder = globalThis.TextEncoder;

class TextEncoderWithEncodeInto extends NativeTextEncoder {
  encodeInto(source: string, destination: Uint8Array): { read: number; written: number } {
    let read = 0;
    let written = 0;
    for (const char of source) {
      const bytes = super.encode(char);
      if (written + bytes.length > destination.length) break;
      destination.set(bytes, written);
      written += bytes.length;
      read += char.length;
    }
    return { read, written };
  }
}

export const TextEncoder: typeof NativeTextEncoder =
  typeof NativeTextEncoder.prototype.encodeInto === 'function' ? NativeTextEncoder : TextEncoderWithEncodeInto;
