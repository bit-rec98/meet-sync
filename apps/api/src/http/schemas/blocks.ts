import { z } from 'zod';

export const blockParamsSchema = z.strictObject({ userId: z.uuid() });
