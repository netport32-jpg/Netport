/**
 * Creates one test sign-in per department in an existing ISP workspace, so each staff view can be
 * checked by hand. Development and staging only: it refuses to run in production.
 *
 *   npm run seed:test-staff -- --tenant smoke-isp-1123
 *
 * The password is TEST_STAFF_PASSWORD, or ChangeMe123! when unset. Running it again resets the
 * passwords and roles of the same accounts; it never touches other staff.
 */
import 'reflect-metadata';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../config/env';
import { createPool } from '../database/database.service';
import * as schema from '../database/schema';
import { hashPassword } from '../auth/passwords';
import { zPassword } from '../common/zod.pipe';
import type { PermissionCode } from '../common/permissions';

interface TestStaff {
  local: string;
  fullName: string;
  department: string;
  /** A preset role slug, or a custom role made here. */
  role: string;
}

/** A field technician: their jobs and the customer in front of them, nothing else. */
const FIELD_ROLE = {
  slug: 'field_technician',
  name: 'Field Technician',
  description: 'Installs and repairs: their own jobs and the customers they visit.',
  permissions: ['customers.view', 'jobs.view', 'jobs.work', 'tickets.view', 'network.view'] satisfies PermissionCode[],
};

const STAFF: TestStaff[] = [
  { local: 'manager', fullName: 'Grace Wanjiru', department: 'Management', role: 'super_admin' },
  { local: 'support', fullName: 'Brian Otieno', department: 'Customer Care', role: 'customer_service' },
  { local: 'accounts', fullName: 'Mercy Achieng', department: 'Finance', role: 'accounting' },
  { local: 'marketing', fullName: 'Kevin Mutua', department: 'Sales & Marketing', role: 'marketing' },
  { local: 'noc', fullName: 'Faith Njeri', department: 'Network Operations', role: 'tech_support' },
  { local: 'field', fullName: 'Dennis Kiprop', department: 'Field Installations', role: FIELD_ROLE.slug },
];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (env.NODE_ENV === 'production') throw new Error('seed:test-staff is for development and staging only');
  const slug = arg('tenant');
  if (!slug) throw new Error('Usage: npm run seed:test-staff -- --tenant <workspace slug>');
  const password = zPassword.parse(process.env.TEST_STAFF_PASSWORD ?? 'ChangeMe123!');
  const passwordHash = await hashPassword(password);

  const pool = createPool(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL);
  const db = drizzle(pool, { schema });
  try {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.bypass_rls', 'on', true)`);
      const [tenant] = await tx.select().from(schema.tenants).where(eq(schema.tenants.slug, slug));
      if (!tenant) throw new Error(`No workspace with slug ${slug}`);

      let [field] = await tx
        .select()
        .from(schema.staffRoles)
        .where(and(eq(schema.staffRoles.tenantId, tenant.id), eq(schema.staffRoles.slug, FIELD_ROLE.slug)));
      if (!field) {
        [field] = await tx
          .insert(schema.staffRoles)
          .values({ tenantId: tenant.id, slug: FIELD_ROLE.slug, name: FIELD_ROLE.name, description: FIELD_ROLE.description })
          .returning();
        await tx
          .insert(schema.staffRolePermissions)
          .values(FIELD_ROLE.permissions.map((permissionCode) => ({ tenantId: tenant.id, roleId: field.id, permissionCode })));
      }
      const roles = await tx.select().from(schema.staffRoles).where(eq(schema.staffRoles.tenantId, tenant.id));

      const out: { email: string; fullName: string; department: string; role: string; reviewCode: string }[] = [];
      for (const s of STAFF) {
        const role = roles.find((r) => r.slug === s.role);
        if (!role) throw new Error(`Role ${s.role} is missing in ${slug}`);
        const email = `${s.local}@${slug}.local`;
        const [existing] = await tx
          .select()
          .from(schema.staffUsers)
          .where(and(eq(schema.staffUsers.tenantId, tenant.id), sql`lower(${schema.staffUsers.email}) = ${email}`));
        const values = {
          fullName: s.fullName,
          department: s.department,
          passwordHash,
          status: 'active' as const,
          emailVerifiedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        };
        const [user] = existing
          ? await tx.update(schema.staffUsers).set(values).where(eq(schema.staffUsers.id, existing.id)).returning()
          : await tx.insert(schema.staffUsers).values({ tenantId: tenant.id, email, ...values }).returning();
        await tx.delete(schema.staffRoleAssignments).where(eq(schema.staffRoleAssignments.staffId, user.id));
        await tx.insert(schema.staffRoleAssignments).values({ tenantId: tenant.id, staffId: user.id, roleId: role.id });
        out.push({ email, fullName: s.fullName, department: s.department, role: role.name, reviewCode: user.reviewCode });
      }
      return out;
    });

    console.log(`Test staff in ${slug} (password: ${process.env.TEST_STAFF_PASSWORD ? 'from TEST_STAFF_PASSWORD' : 'ChangeMe123!'})`);
    console.log(`Sign in at ${env.PUBLIC_APP_URL}/auth/staff`);
    console.table(rows);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
