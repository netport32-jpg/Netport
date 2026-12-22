import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { badRequest } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { storedFiles } from '../database/schema';

const ALLOWED_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

/** Image type from magic bytes (never trust the client's content type). */
export function sniffImage(b: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export interface StoredUpload {
  key: string;
  publicUrl: string;
  contentType: string;
  size: number;
}

/**
 * Logo / asset storage: local `uploads/` in dev, optional S3-compatible PUT when configured.
 * Keys are opaque (`tenants/{tenantId}/logo-{token}.{ext}`); public URL is derived.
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
    if (env.S3_PUBLIC_BASE_URL) {
      return `${env.S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`;
    }
    const base = env.API_PUBLIC_URL.replace(/\/$/, '');
    return `${base}/public/uploads/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  async storeLogo(tenantId: string, file: { buffer: Buffer; mimetype: string; size: number; originalname?: string }): Promise<StoredUpload> {
    if (!file?.buffer?.length) throw badRequest('UPLOAD_EMPTY', 'No file uploaded');
    if (file.size > MAX_BYTES) throw badRequest('UPLOAD_TOO_LARGE', 'Logo must be 2 MB or smaller');
    // By its first bytes. No SVG: it is a web page that can carry scripts, served from our address.
    const type = sniffImage(file.buffer);
    if (!type) throw badRequest('UPLOAD_TYPE', 'Use a PNG, JPEG or WebP image');

    const token = randomBytes(12).toString('hex');
    const key = `tenants/${tenantId}/logo-${token}${ALLOWED_MIME[type]}`;

    if (this.s3Enabled()) await this.putS3(key, file.buffer, type);
    else await this.putDb(tenantId, key, file.buffer, type);

    return { key, publicUrl: this.publicUrlFor(key), contentType: type, size: file.size };
  }

  /** A public upload (logos only: `tenants/{id}/logo-{random}.{ext}`). S3 files are served from the bucket. */
  async openPublic(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    if (!/^tenants\/[0-9a-f-]{36}\/logo-[0-9a-f]{24}\.(png|jpg|webp)$/.test(key)) return null;
    return this.getStored(key);
  }

  private s3Enabled() {
    return !!(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  }

  /** One SigV4-signed request to the bucket (path-style when S3_ENDPOINT is set). */
  private async s3(method: 'PUT' | 'GET', key: string, body?: Buffer, contentType = 'application/octet-stream') {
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
   * Private image (job photos): checked by its first bytes, not the client's content type, and
   * stored under a path the public uploads route never serves. Read back with {@link readPrivate}.
   */
  async storePrivateImage(tenantId: string, folder: string, file: { buffer: Buffer; size: number }, maxBytes = 5 * 1024 * 1024): Promise<{ key: string; contentType: string; size: number }> {
    if (!file?.buffer?.length) throw badRequest('UPLOAD_EMPTY', 'No file uploaded');
    if (file.size > maxBytes) throw badRequest('UPLOAD_TOO_LARGE', `Photos must be ${Math.round(maxBytes / 1024 / 1024)} MB or smaller`);
    const type = sniffImage(file.buffer);
    if (!type) throw badRequest('UPLOAD_TYPE', 'Use a JPEG, PNG or WebP photo');
    if (!/^[a-z0-9/-]+$/.test(folder)) throw badRequest('UPLOAD_FOLDER', 'Invalid folder');
    const key = `private/${tenantId}/${folder}/${randomBytes(12).toString('hex')}${ALLOWED_MIME[type]}`;
    if (this.s3Enabled()) await this.putS3(key, file.buffer, type);
    else await this.putDb(tenantId, key, file.buffer, type);
    return { key, contentType: type, size: file.size };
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
