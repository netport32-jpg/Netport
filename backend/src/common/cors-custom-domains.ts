/** Sync allowlist hook for verified custom domains (wired from CustomDomainsService). */
let checker: ((hostname: string) => boolean) | null = null;

export function setCorsCustomDomainChecker(fn: (hostname: string) => boolean): void {
  checker = fn;
}

export function isCorsAllowedCustomDomain(hostname: string): boolean {
  return checker?.(hostname) ?? false;
}
