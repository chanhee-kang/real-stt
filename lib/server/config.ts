export type PublicConfig = {
  elevenlabsConfigured: boolean;
  anthropicConfigured: boolean;
  deeplConfigured: boolean;
};

export function readPublicConfig(): PublicConfig {
  return {
    elevenlabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY?.trim()),
    anthropicConfigured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    deeplConfigured: Boolean(process.env.DEEPL_API_KEY?.trim()),
  };
}

export function storeTranscriptsEnabled(): boolean {
  return process.env.STORE_TRANSCRIPTS !== 'false';
}

export const FALLBACK_REALTIME_MODEL = 'claude-haiku-4-5';
export const FALLBACK_QUALITY_MODEL = 'claude-sonnet-4-5';

export function realtimeModel(): string {
  return process.env.CLAUDE_MODEL_REALTIME?.trim() || FALLBACK_REALTIME_MODEL;
}

export function qualityModel(): string {
  return process.env.CLAUDE_MODEL_QUALITY?.trim() || FALLBACK_QUALITY_MODEL;
}

export function sttModel(): string {
  const model = process.env.ELEVENLABS_STT_MODEL?.trim() || 'scribe_v3_live';
  if (model === 'scribe_v3_live' || model === 'scribe_v2_realtime') return model;
  console.error('stt-model.invalid');
  return 'scribe_v3_live';
}
