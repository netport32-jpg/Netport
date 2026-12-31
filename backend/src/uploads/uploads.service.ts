import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { badRequest } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { storedFiles } from '../database/schema';
import { rebuildLogo, rebuildPhoto, sniffImage } from './images';

const ALLOWED_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export interface StoredUpload {
  key: string;
  publicUrl: string;
  contentType: string;
  size: number;
}

/** Public address of a stored file. */
export function publicFileUrl(key: string): string {
  if (env.S3_PUBLIC_BASE_URL) return `${env.S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`;
  return `${env.API_PUBLIC_URL.replace(/\/$/, '')}/public/uploads/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Logo / asset storage: local `uploads/` in dev, optional S3-compatible PUT when configured.
 * Keys are opaque (`tenants/{tenantId}/mark-{token}.png`, older ones `logo-{token}.{ext}`); public URL is derived.
 */
@Injectable()
export class UploadsService implements OnModuleInit {
  private readonly log = new Logger(UploadsService.name);
  private localRoot = '';

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    this.localRoot = env.UPLOAD_DIR || join(process.cwd(), 'uploads');
    if (!this.s3Enabled()) this.log.log('No S3 bucket: uploads are kept in the database');
  }

  /**
   * Without S3, files live in Postgres: the server's own disk is wiped on every deploy, which
   * made logos and job photos disappear. Logos are small, so this is cheap.
   */
  private async putDb(tenantId: string, key: string, body: Buffer, contentType: string) {
    await this.db.asSystem((tx) => tx.insert(storedFiles).values({ key, tenantId, contentType, size: body.length, body }).onConflictDoNothing());
  }

  private async getStored(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    const [row] = await this.db.asSystem((tx) => tx.select({ body: storedFiles.body, contentType: storedFiles.contentType }).from(storedFiles).where(eq(storedFiles.key, key)));
    if (row) return { body: row.body, contentType: row.contentType };
    // Files written to disk before uploads moved into the database (development machines).
    const abs = join(this.localRoot, ...key.split('/'));
    if (!abs.startsWith(this.localRoot) || !existsSync(abs)) return null;
    const ext = extname(abs).toLowerCase();
    return { body: readFileSync(abs), contentType: Object.entries(ALLOWED_MIME).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream' };
  }

  publicUrlFor(key: string): string {
    return publicFileUrl(key);
  }

  async storeLogo(tenantId: string, file: { buffer: Buffer; mimetype: string; size: number; originalname?: string }): Promise<StoredUpload> {
    if (!file?.buffer?.length) throw badRequest('UPLOAD_EMPTY', 'No file uploaded');
    if (file.size > MAX_BYTES) throw badRequest('UPLOAD_TOO_LARGE', 'Logo must be 2 MB or smaller');
    // By its first bytes. No SVG: it is a web page that can carry scripts, served from our address.
    const type = sniffImage(file.buffer);
    if (!type) throw badRequest('UPLOAD_TYPE', 'Use a PNG, JPEG or WebP image');

    const made = await rebuildLogo(file.buffer);
    const key = `tenants/${tenantId}/mark-${randomBytes(12).toString('hex')}.png`;
    const icons = this.iconKeys(key)!;
    // The logo itself last: once it can be seen, its icons are there too.
    await this.put(tenantId, icons.icon192, made.icon192, 'image/png');
    await this.put(tenantId, icons.icon512, made.icon512, 'image/png');
    await this.put(tenantId, key, made.logo, 'image/png');
    return { key, publicUrl: this.publicUrlFor(key), contentType: 'image/png', size: made.logo.length };
  }

  /** The square app icons made with a logo; null for logos uploaded before icons were made. */
  iconKeys(logoKey: string): { icon192: string; icon512: string } | null {
    const m = /^(tenants\/[0-9a-f-]{36}\/)mark-([0-9a-f]{24})\.png$/.exec(logoKey);
    return m ? { icon192: `${m[1]}icon192-${m[2]}.png`, icon512: `${m[1]}icon512-${m[2]}.png` } : null;
  }

  /** Key of a logo we store, from its public address; null for a logo hosted elsewhere. */
  logoKeyFromUrl(tenantId: string, url: string | null | undefined): string | null {
    const key = /(tenants\/[0-9a-f-]{36}\/(?:logo|mark)-[0-9a-f]{24}\.(?:png|jpg|webp))$/.exec(url ?? '')?.[1];
    return key?.startsWith(`tenants/${tenantId}/`) ? key : null;
  }

  /** Removes a replaced logo and its icons. A leftover file harms nothing, so this never fails the caller. */
  async removeLogo(key: string): Promise<void> {
    const icons = this.iconKeys(key);
    const keys = icons ? [key, icons.icon192, icons.icon512] : [key];
    try {
      if (this.s3Enabled()) await Promise.all(keys.map((k) => this.s3('DELETE', k)));
      else await this.db.asSystem((tx) => tx.delete(storedFiles).where(inArray(storedFiles.key, keys)));
    } catch (err) {
      this.log.warn({ err, key }, 'Old logo was not removed');
    }
  }

  private put(tenantId: string, key: string, body: Buffer, contentType: string): Promise<unknown> {
    return this.s3Enabled() ? this.putS3(key, body, contentType) : this.putDb(tenantId, key, body, contentType);
  }

  /** A public upload (a logo or its icons). S3 files are served from the bucket. */
  async openPublic(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    if (!/^tenants\/[0-9a-f-]{36}\/(?:logo|mark|icon192|icon512)-[0-9a-f]{24}\.(png|jpg|webp)$/.test(key)) return null;
    return this.getStored(key);
  }

  private s3Enabled() {
    return !!(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  }

  /** One SigV4-signed request to the bucket (path-style when S3_ENDPOINT is set). */
  private async s3(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer, contentType = 'application/octet-stream') {
    const url = env.S3_ENDPOINT
      ? `${env.S3_ENDPOINT.replace(/\/$/, '')}/${env.S3_BUCKET}/${key}`
      : `https://${env.S3_BUCKET}.s3.${env.S3_REGION ?? 'us-east-1'}.amazonaws.com/${key}`;
    const { createHmac, createHash } = await import('node:crypto');
    const region = env.S3_REGION ?? 'us-east-1';
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = createHash('sha256')
      .update(body ?? Buffer.alloc(0))
      .digest('hex');
    const host = new URL(url).host;
    const withType = method === 'PUT';
    const canonicalHeaders = `${withType ? `content-type:${contentType}\n` : ''}host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = `${withType ? 'content-type;' : ''}host;x-amz-content-sha256;x-amz-date`;
    const canonicalRequest = [method, new URL(url).pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
    const kDate = createHmac('sha256', `AWS4${env.S3_SECRET_ACCESS_KEY}`).update(dateStamp).digest();
    const kRegion = createHmac('sha256', kDate).update(region).digest();
    const kService = createHmac('sha256', kRegion).update('s3').digest();
    const kSigning = createHmac('sha256', kService).update('aws4_request').digest();
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    return fetch(url, {
      method,
      headers: {
        ...(withType ? { 'Content-Type': contentType } : {}),
        Host: host,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        Authorization: `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body: body ? new Uint8Array(body) : undefined,
    });
  }

  private async putS3(key: string, body: Buffer, contentType: string) {
    const res = await this.s3('PUT', key, body, contentType);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      this.log.error(`S3 PUT failed ${res.status}: ${text.slice(0, 200)}`);
      throw badRequest('UPLOAD_FAILED', 'Could not store the file in object storage');
    }
  }

  /**
   * Private image (job photos): checked by its first bytes, rebuilt from its pixels (see images.ts)
   * and stored under a path the public uploads route never serves. Read back with {@link readPrivate}.
   */
  async storePrivateImage(tenantId: string, folder: string, file: { buffer: Buffer; size: number }, maxBytes = 5 * 1024 * 1024): Promise<{ key: string; contentType: string; size: number }> {
    if (!file?.buffer?.length) throw badRequest('UPLOAD_EMPTY', 'No file uploaded');
    if (file.size > maxBytes) throw badRequest('UPLOAD_TOO_LARGE', `Photos must be ${Math.round(maxBytes / 1024 / 1024)} MB or smaller`);
    const type = sniffImage(file.buffer);
    if (!type) throw badRequest('UPLOAD_TYPE', 'Use a JPEG, PNG or WebP photo');
    if (!/^[a-z0-9/-]+$/.test(folder)) throw badRequest('UPLOAD_FOLDER', 'Invalid folder');
    const body = await rebuildPhoto(file.buffer, type);
    const key = `private/${tenantId}/${folder}/${randomBytes(12).toString('hex')}.jpg`;
    await this.put(tenantId, key, body, 'image/jpeg');
    return { key, contentType: 'image/jpeg', size: body.length };
  }

  /** Bytes of a private upload; the caller has already checked the reader may see it. */
  async readPrivate(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    if (!/^private\/[a-zA-Z0-9/._-]+$/.test(key) || key.includes('..')) return null;
    const ext = extname(key).toLowerCase();
    const contentType = Object.entries(ALLOWED_MIME).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
    if (this.s3Enabled()) {
      const res = await this.s3('GET', key);
      return res.ok ? { body: Buffer.from(await res.arrayBuffer()), contentType } : null;
    }
    const stored = await this.getStored(key);
    return stored ? { body: stored.body, contentType } : null;
  }
}
