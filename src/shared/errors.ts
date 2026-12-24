import { z } from 'zod';
import { interruption } from './chat';
import { skillError } from './skills';
export const code = z.enum([
  ...interruption.options,
  'conflict',
  'missing',
  'budget',
  ...skillError.options,
  'invalid',
  'denied',
  'busy',
  'unavailable',
  'storage',
  'workspace',
  'recovery',
]);
