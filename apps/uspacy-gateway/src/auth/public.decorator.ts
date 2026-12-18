import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';

/**
 * Opens one route handler to everyone, without a key. Every other route stays
 * closed, so this is a deliberate act: use it only for an answer that holds
 * no data. A method decorator only: on a class the guard would ignore it, so
 * the compiler refuses it there.
 */
export const Public = (): MethodDecorator => SetMetadata(IS_PUBLIC, true);
