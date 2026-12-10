import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Explicit opt-in suite for proposed, not yet applied channel SQL; required CI keeps its original glob.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ['docs/channels/tests/**/*.{test,spec}.{ts,tsx}'] },
});
