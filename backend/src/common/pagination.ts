import { z } from 'zod';

export const MAX_PAGE_SIZE = 100;

export const zPageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(25),
});

export type PageQuery = z.infer<typeof zPageQuery>;

/** All list endpoints return this envelope. */
export interface Paginated<T> {
  data: T[];
  meta: { page: number; limit: number; total: number; hasMore: boolean };
}

export function paged<T>(data: T[], total: number, q: PageQuery): Paginated<T> {
  return { data, meta: { page: q.page, limit: q.limit, total, hasMore: q.page * q.limit < total } };
}

/** For small, naturally bounded collections (roles, plans, categories). */
export function listOf<T>(data: T[]): Paginated<T> {
  return { data, meta: { page: 1, limit: data.length, total: data.length, hasMore: false } };
}

export const offsetOf = (q: PageQuery) => (q.page - 1) * q.limit;
