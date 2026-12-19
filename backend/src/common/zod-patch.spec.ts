import { z } from 'zod';
import { zPatch } from './zod.pipe';

describe('zPatch', () => {
  const create = z
    .object({
      name: z.string().min(2),
      port: z.coerce.number().int().default(443),
      roleIds: z.array(z.string()).default([]),
      mode: z.enum(['a', 'b']).default('a'),
    })
    .strict();

  it('leaves out every field the client did not send (no defaults)', () => {
    expect(zPatch(create).parse({ name: 'Router' })).toEqual({ name: 'Router' });
    expect(zPatch(create).parse({})).toEqual({});
  });

  it('still validates and coerces the fields that were sent', () => {
    expect(zPatch(create).parse({ port: '8729', roleIds: [] })).toEqual({ port: 8729, roleIds: [] });
    expect(() => zPatch(create).parse({ name: 'x' })).toThrow();
    expect(() => zPatch(create).parse({ unknown: 1 })).toThrow();
  });
});
