import https from 'node:https';
import axios, { AxiosError, type AxiosInstance } from 'axios';
import { env } from '../config/env';
import { decryptSecret } from '../common/crypto';
import { hubFailed, hubsFor, hubWorked } from './hub-routes';

export class RouterError extends Error {
  constructor(
    message: string,
    /** Retrying can't help (bad credentials, unknown user, unsupported device). */
    readonly permanent = false,
  ) {
    super(message);
  }
}

export interface RestTarget {
  host: string;
  port: number;
  useTls: boolean;
  username: string;
  password: string;
}

/** REST target for a NAS row (decrypts the API password with the tenant as AAD). */
export function restTargetOf(nas: { host: string; port: number; useTls: boolean; apiUsername: string; apiPasswordEnc: string; tenantId: string }): RestTarget {
  return { host: nas.host, port: nas.port, useTls: nas.useTls, username: nas.apiUsername, password: decryptSecret(nas.apiPasswordEnc, nas.tenantId) };
}

function describe(err: unknown): RouterError {
  if (err instanceof AxiosError) {
    const status = err.response?.status;
    const detail = (err.response?.data as { detail?: string; message?: string } | undefined)?.detail ?? err.message;
    if (status === 401 || status === 403) return new RouterError(`Router rejected credentials (${status})`, true);
    if (status === 404) return new RouterError('Router REST path not found (is RouterOS v7 REST enabled?)', true);
    if (status && status >= 400 && status < 500) return new RouterError(`Router error ${status}: ${detail}`, true);
    return new RouterError(`Router unreachable: ${detail}`);
  }
  return new RouterError(err instanceof Error ? err.message : 'Router request failed');
}

/**
 * RouterOS v7 REST API (`/rest/...`). Reached over the ISP's VPN; credentials are
 * a least-privilege API user stored encrypted per device.
 */
export class MikrotikRest {
  private readonly direct: AxiosInstance | null;

  constructor(private readonly target: RestTarget) {
    // Render workers cannot join the ISP VPN; with hubs configured, traffic goes to a hub's
    // router-gateway which forwards onto the tunnel (see docs/ROUTERS.md).
    this.direct = hubsFor(target.host).length ? null : this.client();
  }

  private client(relay?: string): AxiosInstance {
    const t = this.target;
    const direct = `${t.useTls ? 'https' : 'http'}://${t.host}:${t.port}/rest`;
    return axios.create({
      baseURL: relay ? `${relay}/rest` : direct,
      auth: relay ? undefined : { username: t.username, password: t.password },
      timeout: env.ROUTER_HTTP_TIMEOUT_MS,
      httpsAgent: !relay && t.useTls ? new https.Agent({ rejectUnauthorized: env.ROUTER_TLS_REJECT_UNAUTHORIZED }) : undefined,
      headers: {
        'content-type': 'application/json',
        ...(relay
          ? {
              'X-Target-Host': t.host,
              'X-Target-Port': String(t.port),
              'X-Target-Tls': t.useTls ? '1' : '0',
              'X-Target-User': t.username,
              'X-Target-Password': t.password,
              ...(env.VPN_RELAY_TOKEN ? { Authorization: `Bearer ${env.VPN_RELAY_TOKEN}` } : {}),
            }
          : {}),
      },
    });
  }

  /**
   * Tries each hub in turn. A write moves to the next hub only when the router certainly did not
   * receive it; a read may always be repeated.
   */
  private async send<T>(method: 'get' | 'patch' | 'post' | 'delete', path: string, o: { params?: Record<string, string>; data?: unknown } = {}): Promise<T> {
    if (this.direct) return (await this.direct.request<T>({ method, url: path, ...o })).data;
    const hubs = hubsFor(this.target.host);
    for (let i = 0; ; i++) {
      try {
        const res = await this.client(hubs[i]).request<T>({ method, url: path, ...o });
        hubWorked(hubs[i], this.target.host);
        return res.data;
      } catch (err) {
        const e = err instanceof AxiosError ? err : null;
        const hubDown = !!e && !e.response;
        const routerAway = e?.response?.status === 504;
        if (hubDown) hubFailed(hubs[i]);
        const unsent = (hubDown && /^(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)$/.test(e.code ?? '')) || (routerAway && (e.response!.data as { sent?: boolean } | undefined)?.sent === false);
        if (i + 1 < hubs.length && (unsent || (method === 'get' && (hubDown || routerAway)))) continue;
        throw err;
      }
    }
  }

  async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    try {
      return await this.send<T>('get', path, { params });
    } catch (err) {
      throw describe(err);
    }
  }

  async patch(path: string, body: Record<string, unknown>): Promise<void> {
    try {
      await this.send('patch', path, { data: body });
    } catch (err) {
      throw describe(err);
    }
  }

  async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    try {
      return await this.send<T>('post', path, { data: body });
    } catch (err) {
      throw describe(err);
    }
  }

  async delete(path: string): Promise<void> {
    try {
      await this.send('delete', path);
    } catch (err) {
      throw describe(err);
    }
  }

  async identity(): Promise<{ name: string; version?: string }> {
    const id = await this.get<{ name: string }>('/system/identity');
    const res = await this.get<{ version?: string }>('/system/resource').catch(() => ({ version: undefined }));
    return { name: id.name, version: res.version };
  }
}

type RosItem = { '.id': string; name?: string; disabled?: string; user?: string };

/** Suspend / restore PPPoE secrets and hotspot users on the ISP core router. */
export class MikrotikCoreAdapter {
  constructor(private readonly ros: MikrotikRest) {}

  async setEnabled(type: 'pppoe' | 'hotspot', username: string, enabled: boolean): Promise<{ changed: boolean; disconnected: number }> {
    const base = type === 'pppoe' ? '/ppp/secret' : '/ip/hotspot/user';
    const items = await this.ros.get<RosItem[]>(base, { name: username });
    const item = items.find((i) => i.name === username);
    if (!item) throw new RouterError(`${type} user "${username}" not found on router`, true);
    const isDisabled = item.disabled === 'true';
    const changed = isDisabled === enabled;
    if (changed) await this.ros.patch(`${base}/${encodeURIComponent(item['.id'])}`, { disabled: enabled ? 'false' : 'true' });
    // Kick the live session so a suspension takes effect immediately.
    const disconnected = enabled ? 0 : await this.kick(type, username);
    return { changed, disconnected };
  }

  /**
   * Moves a PPPoE secret / hotspot user to another profile (speed). RouterOS applies the
   * profile on the next session, so the live session is reconnected (a few seconds).
   */
  async setProfile(type: 'pppoe' | 'hotspot', username: string, profile: string): Promise<{ changed: boolean; reconnected: number }> {
    const base = type === 'pppoe' ? '/ppp/secret' : '/ip/hotspot/user';
    const items = await this.ros.get<(RosItem & { profile?: string })[]>(base, { name: username });
    const item = items.find((i) => i.name === username);
    if (!item) throw new RouterError(`${type} user "${username}" not found on router`, true);
    if (item.profile === profile) return { changed: false, reconnected: 0 };
    await this.ros.patch(`${base}/${encodeURIComponent(item['.id'])}`, { profile });
    return { changed: true, reconnected: await this.kick(type, username) };
  }

  /** Every PPPoE secret and hotspot user (name, disabled, profile) for the reconciler. */
  async listAccounts(): Promise<{ type: 'pppoe' | 'hotspot'; username: string; disabled: boolean; profile: string | null }[]> {
    const read = async (type: 'pppoe' | 'hotspot') => {
      const base = type === 'pppoe' ? '/ppp/secret' : '/ip/hotspot/user';
      type Row = RosItem & { profile?: string };
      const items: Row[] = await this.ros
        .get<Row[]>(base, { '.proplist': 'name,disabled,profile' })
        // No hotspot package/configuration on this router: nothing to compare.
        .catch((e: RouterError) => (type === 'hotspot' && e.permanent ? ([] as Row[]) : Promise.reject(e)));
      return items.filter((i) => i.name).map((i) => ({ type, username: i.name!, disabled: i.disabled === 'true', profile: i.profile ?? null }));
    };
    return [...(await read('pppoe')), ...(await read('hotspot'))];
  }

  private async kick(type: 'pppoe' | 'hotspot', username: string): Promise<number> {
    const activeBase = type === 'pppoe' ? '/ppp/active' : '/ip/hotspot/active';
    const filter: Record<string, string> = type === 'pppoe' ? { name: username } : { user: username };
    const active = await this.ros.get<RosItem[]>(activeBase, filter).catch(() => [] as RosItem[]);
    let n = 0;
    for (const a of active) {
      await this.ros.delete(`${activeBase}/${encodeURIComponent(a['.id'])}`).catch(() => undefined);
      n++;
    }
    return n;
  }
}

/** Customer-premises MikroTik: Wi-Fi passphrase via RouterOS v7 `wifi` (falls back to legacy `wireless`). */
export class MikrotikCpeAdapter {
  constructor(private readonly ros: MikrotikRest) {}

  async setWifiPassword(password: string, target?: string | null): Promise<{ path: string; updated: number }> {
    // RouterOS 7.13+ (wifi / wifiwave2 package)
    const modern = await this.ros.get<RosItem[]>('/interface/wifi/security').catch((e: RouterError) => (e.permanent ? null : Promise.reject(e)));
    if (modern && modern.length > 0) {
      const targets = target ? modern.filter((s) => s.name === target) : modern;
      if (targets.length === 0) throw new RouterError(`Wi-Fi security profile "${target}" not found`, true);
      for (const s of targets) await this.ros.patch(`/interface/wifi/security/${encodeURIComponent(s['.id'])}`, { passphrase: password });
      return { path: 'interface/wifi/security', updated: targets.length };
    }
    const legacy = await this.ros.get<RosItem[]>('/interface/wireless/security-profiles');
    const targets = target ? legacy.filter((s) => s.name === target) : legacy.filter((s) => s.name === 'default' || legacy.length === 1);
    if (targets.length === 0) throw new RouterError('No wireless security profile found on CPE', true);
    for (const s of targets) {
      await this.ros.patch(`/interface/wireless/security-profiles/${encodeURIComponent(s['.id'])}`, {
        'wpa2-pre-shared-key': password,
        'wpa-pre-shared-key': password,
      });
    }
    return { path: 'interface/wireless/security-profiles', updated: targets.length };
  }

  async reboot(): Promise<void> {
    await this.ros.post('/system/reboot', {}).catch((e: RouterError) => {
      // The router drops the connection while rebooting.
      if (!/unreachable|socket|ECONNRESET/i.test(e.message)) throw e;
    });
  }
}

/** TR-069 via GenieACS NBI. Tasks are queued at the ACS; 202 means "will apply on next inform". */
export class GenieAcsAdapter {
  private readonly http: AxiosInstance;

  constructor() {
    if (!env.GENIEACS_URL) throw new RouterError('GenieACS is not configured', true);
    this.http = axios.create({
      baseURL: env.GENIEACS_URL.replace(/\/$/, ''),
      timeout: env.ROUTER_HTTP_TIMEOUT_MS,
      auth: env.GENIEACS_USERNAME ? { username: env.GENIEACS_USERNAME, password: env.GENIEACS_PASSWORD ?? '' } : undefined,
    });
  }

  private async parameterPaths(deviceId: string): Promise<string[]> {
    const q = encodeURIComponent(JSON.stringify({ _id: deviceId }));
    const res = await this.http.get<Record<string, unknown>[]>(`/devices/?query=${q}&projection=Device,InternetGatewayDevice`).catch((e) => {
      throw describe(e);
    });
    const dev = res.data[0];
    if (!dev) throw new RouterError(`Device ${deviceId} not found in ACS`, true);
    if ('Device' in dev && dev.Device) {
      // TR-181
      return ['Device.WiFi.AccessPoint.1.Security.KeyPassphrase'];
    }
    // TR-098
    return [
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase',
    ];
  }

  async setWifiPassword(deviceId: string, password: string): Promise<{ state: 'applied' | 'queued_at_acs'; taskId?: string }> {
    const [path] = await this.parameterPaths(deviceId);
    try {
      const res = await this.http.post<{ _id?: string }>(
        `/devices/${encodeURIComponent(deviceId)}/tasks?connection_request&timeout=10000`,
        { name: 'setParameterValues', parameterValues: [[path, password, 'xsd:string']] },
        { validateStatus: (s) => s === 200 || s === 202 },
      );
      return { state: res.status === 200 ? 'applied' : 'queued_at_acs', taskId: res.data?._id };
    } catch (err) {
      throw describe(err);
    }
  }

  /** True when the ACS no longer has the task pending (it was applied or faulted). */
  async taskPending(taskId: string): Promise<boolean> {
    const q = encodeURIComponent(JSON.stringify({ _id: taskId }));
    const res = await this.http.get<unknown[]>(`/tasks/?query=${q}`).catch((e) => {
      throw describe(e);
    });
    return res.data.length > 0;
  }

  async taskFault(deviceId: string): Promise<string | null> {
    const q = encodeURIComponent(JSON.stringify({ device: deviceId }));
    const res = await this.http.get<{ code?: string; message?: string }[]>(`/faults/?query=${q}`).catch(() => ({ data: [] }));
    const f = res.data[0];
    return f ? `${f.code ?? 'fault'}: ${f.message ?? ''}`.trim() : null;
  }

  async reboot(deviceId: string): Promise<{ state: 'applied' | 'queued_at_acs' }> {
    try {
      const res = await this.http.post(`/devices/${encodeURIComponent(deviceId)}/tasks?connection_request`, { name: 'reboot' }, { validateStatus: (s) => s === 200 || s === 202 });
      return { state: res.status === 200 ? 'applied' : 'queued_at_acs' };
    } catch (err) {
      throw describe(err);
    }
  }
}

/** Test seam: the access processor builds adapters through this factory. */
export class RouterAdapterFactory {
  rest(t: RestTarget) {
    return new MikrotikRest(t);
  }
  core(t: RestTarget) {
    return new MikrotikCoreAdapter(this.rest(t));
  }
  cpe(t: RestTarget) {
    return new MikrotikCpeAdapter(this.rest(t));
  }
  acs() {
    return new GenieAcsAdapter();
  }
}
