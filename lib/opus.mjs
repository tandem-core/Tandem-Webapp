// Encodes microphone audio to Ogg Opus while it is being recorded. At 24 kbps a
// recording is about 0.17 MB a minute instead of 1.9 MB as 16 kHz WAV, and the
// file is complete as soon as the recording ends.
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

export const OPUS_TYPE = "audio/ogg";
export const OPUS_BITRATE = "24k";

/**
 * Starts an ffmpeg process that encodes raw s16le mono PCM to Ogg Opus.
 *
 * @param {object} [opts]
 * @param {number} [opts.sampleRate]  of the PCM given to write() (default 16000)
 * @param {string} [opts.bitrate]     ffmpeg -b:a value (default "24k")
 * @param {string} [opts.ffmpeg]      path to ffmpeg (default: the bundled one)
 * @returns {{ write(chunk: Buffer): void, finish(): Promise<Buffer>, cancel(): void }}
 *   write() never throws. finish() ends the input and resolves with the file;
 *   it rejects if ffmpeg could not start, exited with an error, was cancelled,
 *   or produced nothing.
 */
export function opusEncoder({ sampleRate = 16000, bitrate = OPUS_BITRATE, ffmpeg = ffmpegPath } = {}) {
  const out = [];
  let stderr = "";
  let failure = null;
  let proc = null;
  let closed = Promise.resolve(null);

  try {
    proc = spawn(
      ffmpeg,
      // "voip" tunes the encoder for speech.
      ["-loglevel", "error", "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0", "-c:a", "libopus", "-b:a", bitrate, "-application", "voip", "-f", "ogg", "pipe:1"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    proc.stdout.on("data", (c) => out.push(c));
    proc.stderr.on("data", (c) => (stderr += c));
    // ffmpeg exiting early would otherwise surface as an uncaught EPIPE.
    proc.stdin.on("error", (err) => (failure ??= err));
    closed = new Promise((resolve) => {
      proc.on("error", (err) => {
        failure ??= err;
        resolve(null);
      });
      proc.on("close", resolve);
    });
  } catch (err) {
    failure = err;
  }

  return {
    write(chunk) {
      if (!failure && proc?.stdin.writable) proc.stdin.write(chunk);
    },
    async finish() {
      if (proc?.stdin.writable) proc.stdin.end();
      const code = await closed;
      if (failure) throw failure;
      if (code !== 0) throw new Error(stderr.trim() || `ffmpeg exited ${code ?? "early"}`);
      const file = Buffer.concat(out);
      if (!file.length) throw new Error("ffmpeg produced no audio");
      return file;
    },
    cancel() {
      failure ??= new Error("cancelled");
      proc?.kill();
    },
  };
}
