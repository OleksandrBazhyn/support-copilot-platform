import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallsModule } from '../calls/calls.module.js';
import type { Env } from '../config/env.validation.js';
import { TicketsModule } from '../tickets/tickets.module.js';
import {
  COMPANIES_PROVIDER,
  type CompaniesProvider,
} from './companies.provider.js';
import { FallbackTranscriptionProvider } from './fallback.transcription.provider.js';
import { GatewayCompaniesProvider } from './gateway.companies.provider.js';
import { GatewayTranscriptionProvider } from './gateway.transcription.provider.js';
import { LLM_PROVIDER, type LlmProvider } from './llm.provider.js';
import { OpenAiLlmProvider } from './openai.llm.provider.js';
import { ProcessingError } from './processing.errors.js';
import { ProcessingService } from './processing.service.js';
import { RecordingDownloader } from './recording.downloader.js';
import {
  TRANSCRIPTION_PROVIDER,
  type TranscriptionProvider,
} from './transcription.provider.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

// only when processing is off can the gateway be unset (validateEnv), and then
// nothing calls transcribe
const unconfigured: TranscriptionProvider = {
  transcribe: () =>
    Promise.reject(new ProcessingError('gateway is not configured')),
};

// likewise for the companies: only with processing off can the gateway be unset
const noCompanies: CompaniesProvider = {
  companiesByPhone: () =>
    Promise.reject(new ProcessingError('gateway is not configured')),
};

// the company is optional (D-62): where Whisper is the spare transcriber, a
// missing gateway means no companies, not an error
const withoutCompanies: CompaniesProvider = {
  companiesByPhone: () => Promise.resolve([]),
};

export const createCompanies = (
  config: ConfigService<Env, true>,
): CompaniesProvider => {
  const url = config.get('USPACY_GATEWAY_URL', { infer: true });
  const key = config.get('USPACY_GATEWAY_KEY', { infer: true });
  if (url && key) return new GatewayCompaniesProvider({ url, key });
  return config.get('WHISPER_URL', { infer: true })
    ? withoutCompanies
    : noCompanies;
};

// Whisper is a spare: without WHISPER_URL it is off (D-12)
export const createTranscriber = (
  config: ConfigService<Env, true>,
  recordings: RecordingDownloader,
): TranscriptionProvider => {
  const url = config.get('USPACY_GATEWAY_URL', { infer: true });
  const key = config.get('USPACY_GATEWAY_KEY', { infer: true });
  return new FallbackTranscriptionProvider(
    url && key ? new GatewayTranscriptionProvider({ url, key }) : unconfigured,
    config.get('WHISPER_URL', { infer: true })
      ? new WhisperTranscriptionProvider(config, recordings)
      : undefined,
  );
};

// likewise for the LLM: only with processing off can the key or the model be
// unset (validateEnv)
const noLlm: LlmProvider = {
  writeNote: () => Promise.reject(new ProcessingError('llm is not configured')),
  analyzeCall: () =>
    Promise.reject(new ProcessingError('llm is not configured')),
};

// replacing OpenAI is a new class and this one line (D-51)
export const createLlm = (config: ConfigService<Env, true>): LlmProvider => {
  const key = config.get('OPENAI_API_KEY', { infer: true });
  const model = config.get('OPENAI_MODEL', { infer: true });
  return key && model ? new OpenAiLlmProvider({ key, model }) : noLlm;
};

@Module({
  imports: [CallsModule, TicketsModule],
  providers: [
    ProcessingService,
    RecordingDownloader,
    {
      provide: TRANSCRIPTION_PROVIDER,
      inject: [ConfigService, RecordingDownloader],
      useFactory: createTranscriber,
    },
    {
      provide: COMPANIES_PROVIDER,
      inject: [ConfigService],
      useFactory: createCompanies,
    },
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: createLlm,
    },
  ],
})
export class ProcessingModule {}
