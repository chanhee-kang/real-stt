export type SpeakerWord = {
  text: string;
  type?: string;
  speakerId?: string | null;
};

export type SpeakerRun = {
  speakerId?: string;
  text: string;
};

export type SpeakerMark = {
  initial: string;
  color: string;
};

const NUMBERED_COLORS = ['#5b4db8', '#0f8a72', '#c4476a', '#b07d12', '#3d6ea8', '#8a4ea3'];

export function speakerMark(speaker: string): SpeakerMark {
  if (speaker === '나') return { initial: '나', color: '#2f6fed' };
  if (speaker === '상대') return { initial: '상', color: '#e07a2f' };
  const numbered = /^화자\s*(\d+)$/.exec(speaker);
  if (numbered) {
    const index = Number(numbered[1]) - 1;
    return { initial: String(numbered[1]), color: NUMBERED_COLORS[index % NUMBERED_COLORS.length] };
  }
  const initial = speaker.trim().slice(0, 1) || '·';
  return { initial, color: NUMBERED_COLORS[0] };
}

export function speakerLabel(speakerId: string | null | undefined): string | undefined {
  if (!speakerId) return undefined;
  const match = /^speaker_(\d+)$/.exec(speakerId);
  if (!match) return speakerId;
  return `화자 ${Number(match[1]) + 1}`;
}

export function speakerRuns(words: SpeakerWord[]): SpeakerRun[] {
  const runs: SpeakerRun[] = [];
  for (const word of words) {
    if (word.type === 'audio_event') continue;
    const text = word.text ?? '';
    if (!text) continue;
    const speakerId = word.speakerId ?? undefined;
    const last = runs[runs.length - 1];
    if (word.type === 'spacing' && last) {
      last.text += text;
      continue;
    }
    if (last && last.speakerId === speakerId) last.text += text;
    else runs.push({ speakerId, text });
  }
  return runs
    .map((run) => ({ speakerId: run.speakerId, text: run.text.trim() }))
    .filter((run) => run.text.length > 0);
}

export function majoritySpeaker(runs: SpeakerRun[]): string | undefined {
  const counts = new Map<string, number>();
  for (const run of runs) {
    if (!run.speakerId) continue;
    counts.set(run.speakerId, (counts.get(run.speakerId) ?? 0) + run.text.length);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [speakerId, count] of counts) {
    if (count > bestCount) {
      best = speakerId;
      bestCount = count;
    }
  }
  return best;
}
