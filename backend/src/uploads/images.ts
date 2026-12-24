import sharp from 'sharp';
import { badRequest } from '../common/errors';

// Uploads are rare and the server is small: decode one picture at a time and keep nothing in memory.
sharp.cache(false);
sharp.concurrency(1);

export const LOGO_MAX_SIDE = 4000;
export const LOGO_MIN_SIDE = 128;
const LOGO_SIDE = 512;
const PHOTO_SIDE = 2000;
/** JPEG shrinks while it is read, so big phone photos are cheap; PNG and WebP are decoded in full. */
const PHOTO_MAX_PIXELS = { 'image/jpeg': 64_000_000, 'image/png': 24_000_000, 'image/webp': 24_000_000 } as const;

export type ImageType = keyof typeof PHOTO_MAX_PIXELS;

/** Image type from magic bytes (never trust the client's content type). */
export function sniffImage(b: Buffer): ImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

let last: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const run = last.then(job);
  last = run.catch(() => undefined);
  return run;
}

const unreadable = () => badRequest('UPLOAD_TYPE', "This picture can't be read. Save it again as PNG or JPEG and try once more");

/** Size from the header only, before anything is decoded: a tiny file can claim to be enormous. */
async function dimensions(buffer: Buffer) {
  const meta = await sharp(buffer, { limitInputPixels: false }).metadata().catch(() => null);
  if (!meta?.width || !meta.height) throw unreadable();
  return { width: meta.width, height: meta.height };
}

const open = (buffer: Buffer, limitInputPixels: number) => sharp(buffer, { limitInputPixels, failOn: 'error' }).timeout({ seconds: 15 }).autoOrient();

/**
 * Every picture is drawn again from its pixels, so nothing else in the file (hidden data, scripts,
 * location, camera details) is ever stored or served.
 */
export function rebuildLogo(buffer: Buffer): Promise<{ logo: Buffer; icon192: Buffer; icon512: Buffer }> {
  return oneAtATime(async () => {
    const { width, height } = await dimensions(buffer);
    if (width > LOGO_MAX_SIDE || height > LOGO_MAX_SIDE) {
      throw badRequest('UPLOAD_DIMENSIONS', `This logo is ${width} x ${height} pixels. Use one up to ${LOGO_MAX_SIDE} x ${LOGO_MAX_SIDE}`);
    }
    if (Math.max(width, height) < LOGO_MIN_SIDE) {
      throw badRequest('UPLOAD_DIMENSIONS', `This logo is only ${width} x ${height} pixels and would look blurry. Use one at least ${LOGO_MIN_SIDE} pixels wide or tall`);
    }
    try {
      const logo = await open(buffer, LOGO_MAX_SIDE * LOGO_MAX_SIDE)
        .resize({ width: LOGO_SIDE, height: LOGO_SIDE, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9 })
        .toBuffer();
      const icon = async (side: number) => {
        // Phones crop app icons to a circle: keep the whole logo inside the middle.
        const inner = Math.round(side * 0.7);
        const mark = await sharp(logo).resize({ width: inner, height: inner, fit: 'inside' }).png().toBuffer();
        return sharp({ create: { width: side, height: side, channels: 3, background: '#ffffff' } }).composite([{ input: mark, gravity: 'centre' }]).png({ compressionLevel: 9 }).toBuffer();
      };
      return { logo, icon192: await icon(192), icon512: await icon(512) };
    } catch {
      throw unreadable();
    }
  });
}

/** A job photo: upright, at most 2000 pixels, always JPEG. */
export function rebuildPhoto(buffer: Buffer, type: ImageType): Promise<Buffer> {
  return oneAtATime(async () => {
    const { width, height } = await dimensions(buffer);
    const limit = PHOTO_MAX_PIXELS[type];
    if (width * height > limit) throw badRequest('UPLOAD_DIMENSIONS', `This photo is ${width} x ${height} pixels, which is too large. Use up to ${limit / 1_000_000} megapixels`);
    return open(buffer, limit)
      .resize({ width: PHOTO_SIDE, height: PHOTO_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 82 })
      .toBuffer()
      .catch(() => {
        throw unreadable();
      });
  });
}
