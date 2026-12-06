import { z } from 'zod';

export const messageRequestParamsSchema = z.strictObject({ userId: z.uuid() });
