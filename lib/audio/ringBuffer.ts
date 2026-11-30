export type RingItem = {
  audioBase64: string;
  durationMs: number;
};

export function createRingBuffer(maxDurationMs: number) {
  const items: RingItem[] = [];
  let durationMs = 0;

  return {
    push(item: RingItem) {
      items.push(item);
      durationMs += item.durationMs;
      while (durationMs > maxDurationMs && items.length > 1) {
        const removed = items.shift();
        if (!removed) break;
        durationMs -= removed.durationMs;
      }
    },
    drain(): RingItem[] {
      const drained = items.splice(0, items.length);
      durationMs = 0;
      return drained;
    },
    get pending(): number {
      return items.length;
    },
    get durationMs(): number {
      return durationMs;
    },
  };
}

export type RingBuffer = ReturnType<typeof createRingBuffer>;
