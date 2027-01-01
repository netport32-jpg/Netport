/** A deleted customer's number keeps a tag so that someone else can use it; an erased one is gone. */
export function realPhone(phone: string | null | undefined): string | null {
  const p = (phone ?? '').replace(/#deleted-[0-9a-f]{8}$/, '');
  return /^\+?\d{9,15}$/.test(p) ? p : null;
}
