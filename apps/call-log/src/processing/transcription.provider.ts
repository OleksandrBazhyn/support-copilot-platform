export const TRANSCRIPTION_PROVIDER = Symbol('TRANSCRIPTION_PROVIDER');

export interface TranscriptionProvider {
  transcribe(audio: Buffer): Promise<string>;
}
