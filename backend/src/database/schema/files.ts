import { customType, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt } from './_common';
import { tenants } from './platform';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** Uploaded files when no S3 bucket is configured (logos, job photos). Keys are random and never reused. */
export const storedFiles = pgTable(
  'stored_files',
  {
    key: text('key').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    body: bytea('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('stored_files_tenant_idx').on(t.tenantId)],
);
