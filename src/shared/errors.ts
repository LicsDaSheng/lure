import { z } from 'zod';
export const code = z.enum([
  'invalid',
  'denied',
  'busy',
  'unavailable',
  'storage',
  'recovery',
]);
