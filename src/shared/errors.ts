import { z } from 'zod';
import { interruption } from './chat';
export const code = z.enum([
  ...interruption.options,
  'invalid',
  'denied',
  'busy',
  'unavailable',
  'storage',
  'workspace',
  'recovery',
]);
