/**
 * Prints every HTTP route with its access policy as a Markdown table.
 *   npm run routes:list            (stdout)
 *   npm run routes:list -- --json  (machine-readable)
 */
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module';
import { ANY_PERMISSIONS, IS_PUBLIC, PERMISSIONS, PRINCIPALS } from '../common/decorators';

interface RouteInfo {
  method: string;
  path: string;
  controller: string;
  access: string;
}

async function main() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule, DiscoveryModule] }).compile();
  const discovery = moduleRef.get(DiscoveryService);
  const reflector = moduleRef.get(Reflector);
  const scanner = moduleRef.get(MetadataScanner);

  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const cls = wrapper.metatype as (new (...args: unknown[]) => unknown) | undefined;
    if (!cls || !wrapper.instance) continue;
    const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '').replace(/^\/|\/$/g, '');
    const proto = Object.getPrototypeOf(wrapper.instance) as object;
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = (proto as Record<string, unknown>)[name] as object;
      const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (sub === undefined) continue;
      const targets = [handler, cls] as never;
      const perms = reflector.getAllAndOverride<string[]>(PERMISSIONS, targets) ?? [];
      const anyOf = reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS, targets) ?? [];
      const principals = reflector.getAllAndOverride<string[]>(PRINCIPALS, targets) ?? [];
      const access = reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)
        ? 'public'
        : perms.length
          ? `staff: ${perms.join(' + ')}`
          : anyOf.length
            ? `staff: ${anyOf.join(' or ')}`
            : principals.join(', ') || 'NONE';
      routes.push({
        method: RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number],
        path: '/' + [base, String(sub).replace(/^\/|\/$/g, '')].filter(Boolean).join('/'),
        controller: cls.name,
        access,
      });
    }
  }
  await moduleRef.close();
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(routes, null, 2) + '\n');
    return;
  }
  const lines = ['| Method | Path | Access |', '| --- | --- | --- |'];
  for (const r of routes) lines.push(`| ${r.method} | \`${r.path}\` | ${r.access} |`);
  process.stdout.write(lines.join('\n') + '\n');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
