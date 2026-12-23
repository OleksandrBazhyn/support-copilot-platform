import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** What the caller sent is not trusted; a mismatch is a plain `400`. */
export const parse = <S extends z.ZodType>(
  schema: S,
  value: unknown,
): z.output<S> => {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException();
  return result.data;
};

export const idSchema = z.coerce.number().int().positive();
