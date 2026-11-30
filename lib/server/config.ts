export type PublicConfig = {
  elevenlabsConfigured: boolean;
  anthropicConfigured: boolean;
};

export function readPublicConfig(): PublicConfig {
  return {
    elevenlabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY?.trim()),
    anthropicConfigured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
  };
}

export function storeTranscriptsEnabled(): boolean {
  return process.env.STORE_TRANSCRIPTS !== 'false';
}

export function realtimeModel(): string {
  return process.env.CLAUDE_MODEL_REALTIME?.trim() || 'claude-haiku-5-5';
}

export function qualityModel(): string {
  return process.env.CLAUDE_MODEL_QUALITY?.trim() || 'claude-sonnet-5-5';
}

export function sttModel(): string {
  return process.env.ELEVENLABS_STT_MODEL?.trim() || 'scribe_v3_live';
}
