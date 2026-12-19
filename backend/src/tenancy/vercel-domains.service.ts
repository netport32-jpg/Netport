import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';

export interface VercelDomainAttachResult {
  configured: boolean;
  attached: boolean;
  verified: boolean | null;
  error: string | null;
  message: string;
}

/**
 * Attaches ISP custom hostnames to the Vercel SPA project so TLS certs are issued.
 * No-ops (configured=false) when VERCEL_TOKEN / VERCEL_PROJECT_ID are unset.
 */
@Injectable()
export class VercelDomainsService {
  private readonly log = new Logger(VercelDomainsService.name);

  isConfigured(): boolean {
    return !!(env.VERCEL_TOKEN && env.VERCEL_PROJECT_ID);
  }

  /**
   * POST /v10/projects/{id}/domains — idempotent enough for our use:
   * domain already on project → treat as success (GET then verify if needed).
   */
  async ensureDomain(hostname: string): Promise<VercelDomainAttachResult> {
    if (!this.isConfigured()) {
      return {
        configured: false,
        attached: false,
        verified: null,
        error: null,
        message: 'TLS automation not configured',
      };
    }

    const token = env.VERCEL_TOKEN!;
    const projectId = env.VERCEL_PROJECT_ID!;
    const teamQs = env.VERCEL_TEAM_ID ? `?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}` : '';

    try {
      const addUrl = `https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/domains${teamQs}`;
      const addRes = await fetch(addUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: hostname }),
      });

      if (addRes.ok) {
        const body = (await addRes.json()) as { verified?: boolean; name?: string };
        if (body.verified === false) {
          await this.tryVerify(hostname, token, projectId, teamQs);
        }
        this.log.log(`Vercel domain attached: ${hostname}`);
        return {
          configured: true,
          attached: true,
          verified: body.verified ?? null,
          error: null,
          message: body.verified
            ? 'Domain attached on Vercel; TLS certificate will provision shortly.'
            : 'Domain attached on Vercel; certificate pending DNS/verification.',
        };
      }

      const errBody = (await addRes.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
        message?: string;
      };
      const code = errBody.error?.code ?? '';
      const msg = errBody.error?.message ?? errBody.message ?? addRes.statusText;

      // Already on the project — ensure verify, then success.
      if (addRes.status === 409 || code === 'domain_already_in_use' || /already/i.test(msg)) {
        const existing = await this.getDomain(hostname, token, projectId, teamQs);
        if (existing) {
          if (!existing.verified) await this.tryVerify(hostname, token, projectId, teamQs);
          return {
            configured: true,
            attached: true,
            verified: existing.verified,
            error: null,
            message: 'Domain already on Vercel project; TLS will renew as needed.',
          };
        }
      }

      this.log.warn(`Vercel domain attach failed for ${hostname}: ${addRes.status} ${msg}`);
      return {
        configured: true,
        attached: false,
        verified: null,
        error: msg || `Vercel API ${addRes.status}`,
        message: `Could not attach domain on Vercel: ${msg || addRes.status}`,
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Vercel request failed';
      this.log.warn(`Vercel domain attach error for ${hostname}: ${msg}`);
      return {
        configured: true,
        attached: false,
        verified: null,
        error: msg,
        message: `Could not reach Vercel Domains API: ${msg}`,
      };
    }
  }

  private async getDomain(
    hostname: string,
    token: string,
    projectId: string,
    teamQs: string,
  ): Promise<{ verified: boolean } | null> {
    const url = `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(hostname)}${teamQs}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const body = (await res.json()) as { verified?: boolean };
    return { verified: !!body.verified };
  }

  private async tryVerify(
    hostname: string,
    token: string,
    projectId: string,
    teamQs: string,
  ): Promise<void> {
    const url = `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(hostname)}/verify${teamQs}`;
    try {
      await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Non-fatal — CNAME may still be propagating; Vercel will retry cert issuance.
    }
  }
}
