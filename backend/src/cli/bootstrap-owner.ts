/**
 * Creates (or resets the password of) a NetPort platform owner.
 *
 *   npm run bootstrap:owner -- --email you@company.com --name "Your Name"
 *
 * The password is read from NETPORT_OWNER_PASSWORD, or prompted for interactively.
 * This is an operator tool, not seed data: it creates exactly one account.
 */
import 'reflect-metadata';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../config/env';
import { createPool } from '../database/database.service';
import * as schema from '../database/schema';
import { hashPassword } from '../auth/passwords';
import { zEmail, zPassword } from '../common/zod.pipe';
import { assertGoodPassword, STAFF_MIN } from '../auth/password-rules';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function promptHidden(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  const origWrite = (rl as unknown as { _writeToOutput?: (s: string) => void })._writeToOutput;
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
    if (s.startsWith(question)) stdout.write(question);
  };
  const answer = await rl.question(question);
  if (origWrite) (rl as unknown as { _writeToOutput: typeof origWrite })._writeToOutput = origWrite;
  rl.close();
  stdout.write('\n');
  return answer;
}

async function main() {
  const email = zEmail.parse(arg('email') ?? process.env.NETPORT_OWNER_EMAIL);
  const fullName = (arg('name') ?? process.env.NETPORT_OWNER_NAME ?? 'Platform Owner').trim();
  const password = zPassword.parse(process.env.NETPORT_OWNER_PASSWORD ?? (await promptHidden(`Password (at least ${STAFF_MIN} characters; a few plain words work well): `)));
  await assertGoodPassword(password, STAFF_MIN);

  const pool = createPool(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL);
  const db = drizzle(pool, { schema });
  try {
    const passwordHash = await hashPassword(password);
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.bypass_rls', 'on', true)`);
      const [existing] = await tx.select().from(schema.platformUsers).where(sql`lower(${schema.platformUsers.email}) = ${email}`);
      if (existing) {
        await tx
          .update(schema.platformUsers)
          .set({ passwordHash, status: 'active', fullName, lockedUntil: null })
          .where(eq(schema.platformUsers.id, existing.id));
        return 'updated';
      }
      await tx.insert(schema.platformUsers).values({ email, fullName, passwordHash, status: 'active' });
      return 'created';
    });
    console.log(`Platform owner ${email} ${result}. Sign in at ${env.PUBLIC_APP_URL}/auth/platform`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
