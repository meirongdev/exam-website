/**
 * What the pipeline needs from an audio tool: decode a clip to raw samples (with the role's tempo and
 * pitch applied), encode the finished Part, and measure loudness. The real one is ffmpeg
 * (ffmpeg.ts); tests use a fake, so the stages can be tested without ffmpeg installed.
 */
export interface Codec {
  /** Decodes an encoded clip to 16-bit mono samples at SAMPLE_RATE, after the ffmpeg audio `filters`. */
  decode(audio: Buffer, filters?: string[]): Promise<Int16Array>;
  /** Encodes a finished Part: levelled to the target loudness, mono mp3. */
  encode(samples: Int16Array): Promise<Buffer>;
  /** Integrated loudness (LUFS) and true peak (dBTP) of an encoded file. */
  loudness(audio: Buffer): Promise<{ integrated: number; truePeak: number }>;
}

/** What a finished Part is levelled to. Speech at this level is comfortable on a phone speaker and on headphones. */
export const TARGET_LUFS = -19;
export const TRUE_PEAK_DB = -1.5;
/** Level of every spoken clip, before the Part is levelled as a whole; it is only for evening out the voices. */
export const CLIP_RMS_DB = -23;
export const MP3_KBPS = 64;
