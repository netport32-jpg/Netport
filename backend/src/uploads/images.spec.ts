import sharp from 'sharp';
import { rebuildLogo, rebuildPhoto } from './images';

const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } });

describe('uploaded pictures are drawn again', () => {
  it('shrinks a big logo to 512, keeps its shape and transparency, and makes square icons', async () => {
    const out = await rebuildLogo(await picture(4000, 1000).png().toBuffer());
    expect(await sharp(out.logo).metadata()).toMatchObject({ format: 'png', width: 512, height: 128, hasAlpha: true });
    expect(await sharp(out.icon192).metadata()).toMatchObject({ format: 'png', width: 192, height: 192 });
    expect(await sharp(out.icon512).metadata()).toMatchObject({ format: 'png', width: 512, height: 512 });
  });

  it('never enlarges a small logo, and refuses one too small or too large', async () => {
    expect(await sharp((await rebuildLogo(await picture(200, 60).webp().toBuffer())).logo).metadata()).toMatchObject({ width: 200, height: 60 });
    await expect(rebuildLogo(await picture(100, 40).png().toBuffer())).rejects.toThrow(/100 x 40/);
    await expect(rebuildLogo(await picture(4001, 10).png().toBuffer())).rejects.toThrow(/up to 4000 x 4000/);
  });

  it('refuses a tiny file that claims to be enormous without decoding it', async () => {
    const bomb = await picture(200, 200).png().toBuffer();
    bomb.writeUInt32BE(60_000, 16);
    bomb.writeUInt32BE(60_000, 20);
    const before = process.memoryUsage().rss;
    await expect(rebuildLogo(bomb)).rejects.toThrow();
    await expect(rebuildPhoto(bomb, 'image/png')).rejects.toThrow();
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
  });

  it('drops anything hidden after or inside a real picture', async () => {
    const script = '<script>alert(1)</script>';
    const jpeg = await picture(300, 200).flatten().jpeg().withExif({ IFD0: { Copyright: 'secret-owner' }, IFD3: { GPSLatitude: '1/1 17/1 0/1' } }).toBuffer();
    expect((await sharp(jpeg).metadata()).exif).toBeDefined();
    const sent = Buffer.concat([jpeg, Buffer.from(script)]);
    for (const out of [await rebuildPhoto(sent, 'image/jpeg'), (await rebuildLogo(sent)).logo]) {
      expect(out.includes(script)).toBe(false);
      expect(out.includes('secret-owner')).toBe(false);
      expect((await sharp(out).metadata()).exif).toBeUndefined();
    }
  });

  it('refuses a real header with junk behind it', async () => {
    const junk = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('<html>'.repeat(50))]);
    await expect(rebuildLogo(junk)).rejects.toThrow(/can't be read/);
    await expect(rebuildPhoto(junk, 'image/png')).rejects.toThrow(/can't be read/);
  });

  it('turns a sideways phone photo upright and limits it to 2000 pixels', async () => {
    const sideways = await picture(3000, 1500).flatten().jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect(await sharp(await rebuildPhoto(sideways, 'image/jpeg')).metadata()).toMatchObject({ format: 'jpeg', width: 1000, height: 2000 });
  });
});
