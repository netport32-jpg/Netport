import { sql, type SQL } from 'drizzle-orm';

/**
 * SQL test on a `staff_users` row (given by its alias): an owner who has not confirmed their email
 * yet, while that email already owns another ISP and NetPort did not allow a second one.
 * An ISP counts from the moment its owner confirmed the email, so nobody can block an address
 * that is not theirs. Closed ISPs count until their data is erased.
 */
export const waitsForSecondIsp = (s: SQL): SQL => sql`(
  ${s}.is_owner and ${s}.email is not null and ${s}.email_verified_at is null
  and exists (
    select 1 from staff_users o
    where o.is_owner and o.email_verified_at is not null and o.tenant_id <> ${s}.tenant_id and lower(o.email) = lower(${s}.email)
  )
  and not exists (
    select 1 from invites i where i.principal_id = ${s}.id and i.invited_by_type = 'platform_owner'
  )
)`;
