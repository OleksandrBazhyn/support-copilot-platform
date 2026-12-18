export const TRANSCRIPTION_PROVIDER = Symbol('TRANSCRIPTION_PROVIDER');

export interface TranscriptionProvider {
  /**
   * `recordingUrl` is already checked against the allowed host (see
   * `recordingUrl`). A provider that needs the audio itself downloads it;
   * Uspacy fetches the recording on its own.
   */
  transcribe(recordingUrl: string): Promise<string>;
}
