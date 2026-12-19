import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { badRequest } from '../common/errors';
import { csvRow } from '../common/csv';
import { DatabaseService, type Tx } from '../database/database.service';
import { tenantSettings } from '../database/schema';
import { incidentRef } from '../incidents/incident-rules';
import { runRef } from './compensation.service';

export const COMPLIANCE_SECTIONS = ['incidents', 'complaints', 'compensation'] as const;
export type ComplianceSection = (typeof COMPLIANCE_SECTIONS)[number];

/** Short, stable complaint reference shown to the regulator and the customer. */
export const ticketRef = (id: string) => `T-${id.slice(0, 8).toUpperCase()}`;

const hours = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);

/**
 * Monthly compliance pack (§8.2): outages with durations and affected counts, complaints with
 * resolution times, and what was given back. Month boundaries are in the ISP's timezone.
 */
@Injectable()
export class ComplianceService {
  constructor(private readonly db: DatabaseService) {}

  private async range(tx: Tx, tenantId: string, month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest('INVALID_MONTH', 'Month must look like 2026-12');
    const [s] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    const tz = s?.tz ?? 'Africa/Nairobi';
    const r = await tx.execute<{ start: Date; end: Date }>(
      sql`select (${`${month}-01`}::timestamp at time zone ${tz}) as start, ((${`${month}-01`}::timestamp + interval '1 month') at time zone ${tz}) as "end"`,
    );
    return { tz, start: new Date(r.rows[0].start), end: new Date(r.rows[0].end) };
  }

  async report(tenantId: string, month: string) {
    return this.db.tx(async (tx) => {
      const { tz, start, end } = await this.range(tx, tenantId, month);

      const inc = await tx.execute<Record<string, unknown>>(sql`
        select i.id, i.number, i.title, i.scope, i.severity, i.status, i.started_at, i.resolved_at, i.affected_count, i.root_cause,
               i.force_majeure, i.customer_impact, s.name as site,
               extract(epoch from (coalesce(i.resolved_at, now()) - i.started_at)) / 60 as minutes,
               (select count(*) from compensation_grants g where g.incident_id = i.id and g.status = 'applied')::int as compensated,
               (select coalesce(sum(g.value), 0) from compensation_grants g where g.incident_id = i.id and g.status = 'applied')::int as compensation_value,
               (select count(*) from tickets t where t.incident_id = i.id)::int as tickets
        from incidents i left join sites s on s.id = i.site_id
        where i.started_at >= ${start} and i.started_at < ${end}
        order by i.started_at`);

      const tix = await tx.execute<Record<string, unknown>>(sql`
        select t.id, t.created_at, t.resolved_at, t.status, t.priority, t.sla_due_at, t.incident_id, c.name as category, i.number as incident_number,
               extract(epoch from (t.resolved_at - t.created_at)) / 3600 as hours
        from tickets t left join ticket_categories c on c.id = t.category_id left join incidents i on i.id = t.incident_id
        where t.created_at >= ${start} and t.created_at < ${end}
        order by t.created_at`);

      const [stats] = (
        await tx.execute<Record<string, unknown>>(sql`
        select count(*)::int as total,
               count(*) filter (where resolved_at is not null)::int as resolved,
               count(*) filter (where resolved_at is not null and sla_due_at is not null and resolved_at <= sla_due_at)::int as within_sla,
               count(*) filter (where sla_due_at is not null and resolved_at is not null)::int as with_sla,
               percentile_cont(0.5) within group (order by extract(epoch from (resolved_at - created_at)) / 3600) filter (where resolved_at is not null) as median_hours,
               percentile_cont(0.9) within group (order by extract(epoch from (resolved_at - created_at)) / 3600) filter (where resolved_at is not null) as p90_hours
        from tickets where created_at >= ${start} and created_at < ${end}`)
      ).rows;

      const runs = await tx.execute<Record<string, unknown>>(sql`
        select r.number, r.title, r.source, r.grant, r.applied_count, r.total_value, r.applied_at, i.number as incident_number,
               (select full_name from staff_users u where u.id = r.decided_by_id) as approved_by
        from compensation_runs r left join incidents i on i.id = r.incident_id
        where r.status = 'applied' and r.applied_at >= ${start} and r.applied_at < ${end}
        order by r.applied_at`);

      const incidents = inc.rows.map((r) => ({
        ref: incidentRef(Number(r.number)),
        title: String(r.title),
        scope: String(r.scope),
        site: (r.site as string | null) ?? null,
        severity: String(r.severity),
        status: String(r.status),
        startedAt: new Date(r.started_at as string).toISOString(),
        resolvedAt: r.resolved_at ? new Date(r.resolved_at as string).toISOString() : null,
        durationMinutes: Math.round(Number(r.minutes)),
        affectedCustomers: Number(r.affected_count),
        customerImpact: Boolean(r.customer_impact),
        forceMajeure: Boolean(r.force_majeure),
        rootCause: (r.root_cause as string | null) ?? null,
        tickets: Number(r.tickets),
        compensatedCustomers: Number(r.compensated),
        compensationValue: Number(r.compensation_value),
      }));
      const complaints = tix.rows.map((r) => ({
        ref: ticketRef(String(r.id)),
        createdAt: new Date(r.created_at as string).toISOString(),
        category: (r.category as string | null) ?? 'General',
        priority: String(r.priority),
        status: String(r.status),
        resolvedAt: r.resolved_at ? new Date(r.resolved_at as string).toISOString() : null,
        resolutionHours: hours(r.hours),
        withinSla: r.sla_due_at && r.resolved_at ? new Date(r.resolved_at as string) <= new Date(r.sla_due_at as string) : null,
        incidentRef: r.incident_number ? incidentRef(Number(r.incident_number)) : null,
      }));
      const compensation = runs.rows.map((r) => {
        const g = r.grant as { kind: string };
        return {
          ref: runRef(Number(r.number)),
          title: String(r.title),
          source: String(r.source),
          incidentRef: r.incident_number ? incidentRef(Number(r.incident_number)) : null,
          kind: g.kind,
          customers: Number(r.applied_count),
          value: Number(r.total_value),
          approvedBy: (r.approved_by as string | null) ?? (r.source === 'incident' ? 'Outage policy' : null),
          appliedAt: new Date(r.applied_at as string).toISOString(),
        };
      });
      const byCategory = new Map<string, number>();
      for (const c of complaints) byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + 1);
      const ispSide = incidents.filter((i) => i.customerImpact && !i.forceMajeure);

      return {
        month,
        timezone: tz,
        from: start.toISOString(),
        to: end.toISOString(),
        summary: {
          outages: incidents.length,
          customerAffectingOutages: incidents.filter((i) => i.customerImpact).length,
          outageMinutes: ispSide.reduce((a, i) => a + i.durationMinutes, 0),
          customersAffected: incidents.reduce((a, i) => a + i.affectedCustomers, 0),
          complaints: Number(stats.total),
          complaintsResolved: Number(stats.resolved),
          resolvedWithinSlaPct: Number(stats.with_sla) ? Math.round((Number(stats.within_sla) / Number(stats.with_sla)) * 100) : null,
          medianResolutionHours: hours(stats.median_hours),
          p90ResolutionHours: hours(stats.p90_hours),
          compensationRuns: compensation.length,
          customersCompensated: compensation.reduce((a, c) => a + c.customers, 0),
          compensationValue: compensation.reduce((a, c) => a + c.value, 0),
        },
        complaintsByCategory: [...byCategory.entries()].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
        incidents,
        complaints,
        compensation,
      };
    });
  }

  /** One CSV per section (spreadsheet-safe cells). */
  async csv(tenantId: string, month: string, section: ComplianceSection): Promise<string> {
    const r = await this.report(tenantId, month);
    const lines: string[] = [];
    if (section === 'incidents') {
      lines.push(csvRow(['Ref', 'Title', 'Scope', 'Site', 'Severity', 'Status', 'Started', 'Resolved', 'Duration (min)', 'Customers affected', 'Customer impact', 'Force majeure', 'Cause', 'Tickets', 'Customers compensated', 'Compensation (KES)']));
      for (const i of r.incidents) {
        lines.push(csvRow([i.ref, i.title, i.scope, i.site, i.severity, i.status, i.startedAt, i.resolvedAt, i.durationMinutes, i.affectedCustomers, i.customerImpact ? 'yes' : 'no', i.forceMajeure ? 'yes' : 'no', i.rootCause, i.tickets, i.compensatedCustomers, i.compensationValue]));
      }
    } else if (section === 'complaints') {
      lines.push(csvRow(['Ref', 'Received', 'Category', 'Priority', 'Status', 'Resolved', 'Resolution (h)', 'Within SLA', 'Outage']));
      for (const c of r.complaints) {
        lines.push(csvRow([c.ref, c.createdAt, c.category, c.priority, c.status, c.resolvedAt, c.resolutionHours, c.withinSla === null ? '' : c.withinSla ? 'yes' : 'no', c.incidentRef]));
      }
    } else {
      lines.push(csvRow(['Ref', 'Title', 'Source', 'Outage', 'Kind', 'Customers', 'Value (KES)', 'Approved by', 'Applied']));
      for (const c of r.compensation) lines.push(csvRow([c.ref, c.title, c.source, c.incidentRef, c.kind, c.customers, c.value, c.approvedBy, c.appliedAt]));
    }
    return lines.join('\r\n') + '\r\n';
  }
}
