'use client';

import { useEffect } from 'react';
import { applyTheme, useTheme } from '@/lib/client/theme';

export function ThemeSync() {
  const [theme] = useTheme();
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  return null;
}
