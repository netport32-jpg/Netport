import { sql } from 'drizzle-orm';
import { bigint, boolean, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { staffUsers, tenantCollectionAccounts } from './tenancy';
import type { NasNetworkConfig } from '../../network/network-config';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export type SiteKind = 'pop' | 'tower' | 'estate' | 'building' | 'hotspot_venue' | 'office';

/** A physical place the ISP serves from (POP, tower, estate, venue). Routers and nodes hang off sites. */
export const sites = pgTable(
  'sites',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    kind: text('kind').$type<SiteKind>().notNull().default('pop'),
    county: text('county'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    notes: text('notes'),
    /** Payment routing: routers at this site collect into this account unless they set their own. */
    collectionAccountId: uuid('collection_account_id').references(() => tenantCollectionAccounts.id, { onDelete: 'set null' }),
    customFields: jsonb('custom_fields').$type<Record<string, string | number | boolean>>().notNull().default(sql`'{}'::jsonb`),
    /** Technician paged first when this site has an incident (§8.2). */
    onCallStaffId: uuid('on_call_staff_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('sites_tenant_name_uq').on(t.tenantId, sql`lower(${t.name})`)],
);

export type NasRole = 'pppoe' | 'hotspot' | 'both' | 'core';
export type NasMode = 'api' | 'radius';
export type NasOnboarding = 'manual' | 'pending' | 'registered' | 'adopted';

/** ISP core routers (BNG / PPPoE concentrators / hotspot gateways), reached over VPN. */
/** Extra router facts from the heartbeat, for the update centre (§29.1). */
export interface RouterFacts {
  architecture?: string | null;
  freeHddBytes?: number | null;
  totalHddBytes?: number | null;
  firmwareCurrent?: string | null;
  firmwareUpgrade?: string | null;
  updateChannel?: string | null;
  scriptVersion?: number | null;
  /** Survival list: when the router last fetched it, and how many people are on it. */
  graceAt?: string | null;
  graceCount?: number | null;
}

export const nasDevices = pgTable(
  'nas_devices',
  {
    id: pk(),
    tenantId: tenantRef(),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    /** Which subscriber services this router runs (drives the generated script). */
    role: text('role').$type<NasRole>().notNull().default('both'),
    /** radius: router asks us per login; api: we push users to the router. */
    mode: text('mode').$type<NasMode>().notNull().default('api'),
    onboarding: text('onboarding').$type<NasOnboarding>().notNull().default('manual'),
    /** Interfaces, pools and DNS used by the generated script (validated, see network-config.ts). */
    networkConfig: jsonb('network_config').$type<NasNetworkConfig>(),
    /** Tunnel address on the hub; globally unique (the hub routes by it). */
    tunnelIp: text('tunnel_ip'),
    wgPublicKey: text('wg_public_key'),
    radiusSecretEnc: text('radius_secret_enc'),
    /** Secret the router uses for heartbeats/backups (hashed). */
    agentTokenHash: text('agent_token_hash'),
    routerOsVersion: text('router_os_version'),
    boardName: text('board_name'),
    serialNumber: text('serial_number'),
    lastHeartbeatAt: ts('last_heartbeat_at'),
    /** Staff blocked this router: it is refused everywhere until it is set up again with a new key. */
    blockedAt: ts('blocked_at'),
    /** The next setup script must make a new tunnel key (the old one was cancelled or belongs to another router). */
    needsNewKey: boolean('needs_new_key').notNull().default(false),
    facts: jsonb('facts').$type<RouterFacts>().notNull().default({}),
    /** Payment account this router's customers pay into (null = tenant default). */
    collectionAccountId: uuid('collection_account_id').references(() => tenantCollectionAccounts.id, { onDelete: 'set null' }),
    vendor: text('vendor').$type<'mikrotik'>().notNull().default('mikrotik'),
    host: text('host').notNull(),
    port: integer('port').notNull().default(443),
    useTls: boolean('use_tls').notNull().default(true),
    apiUsername: text('api_username').notNull(),
    apiPasswordEnc: text('api_password_enc').notNull(),
    status: text('status').$type<'unknown' | 'online' | 'offline'>().notNull().default('unknown'),
    lastSeenAt: ts('last_seen_at'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('nas_devices_tenant_idx').on(t.tenantId),
    index('nas_devices_site_idx').on(t.tenantId, t.siteId),
    uniqueIndex('nas_devices_tunnel_ip_uq').on(t.tunnelIp).where(sql`${t.tunnelIp} is not null`),
    uniqueIndex('nas_devices_agent_token_uq').on(t.agentTokenHash).where(sql`${t.agentTokenHash} is not null`),
  ],
);

export type RouterCredentialStatus = 'waiting' | 'pending' | 'active' | 'retiring' | 'cancelled';

/**
 * Every tunnel key a router ever registered, so one key can belong to one router only (unique across
 * all ISPs) and a cancelled key never works again. The set in use is also on `nas_devices`; the
 * secret and token here are only for a set that is being introduced (`waiting`: no key yet, `pending`:
 * key not proven yet) or phased out (`retiring`, until `ends_at`). `nas_id` null = router removed.
 */
export const routerCredentials = pgTable(
  'router_credentials',
  {
    id: pk(),
    tenantId: tenantRef(),
    nasId: uuid('nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    status: text('status').$type<RouterCredentialStatus>().notNull(),
    publicKey: text('public_key'),
    /** Null while `pending` when the new key will take over the router's present address. */
    tunnelIp: text('tunnel_ip'),
    radiusSecretEnc: text('radius_secret_enc'),
    agentTokenHash: text('agent_token_hash'),
    createdById: uuid('created_by_id'),
    registeredAt: ts('registered_at'),
    /** When a hub saw a completed WireGuard connection with this key. */
    provenAt: ts('proven_at'),
    endsAt: ts('ends_at'),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** Hubs that no longer hold the cancelled key. */
    hubsConfirmed: text('hubs_confirmed').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('router_credentials_key_uq').on(t.publicKey).where(sql`${t.publicKey} is not null`),
    uniqueIndex('router_credentials_active_uq').on(t.nasId).where(sql`${t.status} = 'active'`),
    uniqueIndex('router_credentials_next_uq').on(t.nasId).where(sql`${t.status} in ('waiting','pending')`),
    index('router_credentials_tenant_idx').on(t.tenantId, t.nasId),
    index('router_credentials_nas_id_fk_idx').on(t.nasId),
    index('router_credentials_tunnel_idx').on(t.tunnelIp).where(sql`${t.status} in ('waiting','pending','retiring')`),
    index('router_credentials_agent_idx').on(t.agentTokenHash).where(sql`${t.agentTokenHash} is not null`),
  ],
);

export type RouterIdentityMode = 'watch' | 'enforce';

/** Per ISP: only record what the hub proves (`watch`, also when there is no row) or act on it (`enforce`). */
export const routerIdentitySettings = pgTable('router_identity_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  mode: text('mode').$type<RouterIdentityMode>().notNull().default('watch'),
  changedAt: ts('changed_at').notNull().defaultNow(),
  changedById: uuid('changed_by_id'),
  /** Set when enforcement was switched off again: it should be back on by then. */
  watchUntil: ts('watch_until'),
});

/** What each router's requests looked like, per day (the watch report). */
export const routerIdentityDaily = pgTable(
  'router_identity_daily',
  {
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    tenantId: tenantRef(),
    matched: bigint('matched', { mode: 'number' }).notNull().default(0),
    unknownAddress: bigint('unknown_address', { mode: 'number' }).notNull().default(0),
    otherRouter: bigint('other_router', { mode: 'number' }).notNull().default(0),
    missing: bigint('missing', { mode: 'number' }).notNull().default(0),
    refused: bigint('refused', { mode: 'number' }).notNull().default(0),
    /** The last address the router gave that was not its own. */
    lastClaimed: text('last_claimed'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.nasId, t.day] }), index('router_identity_daily_tenant_idx').on(t.tenantId, t.day)],
);

export interface HubKey {
  publicKey: string;
  tunnelIp: string | null;
}

/** One row per hub (NetPort's own, not an ISP's): its last peer report and what happened to unknown keys. */
export const routerHubs = pgTable('router_hubs', {
  name: text('name').primaryKey(),
  reportedAt: ts('reported_at'),
  report: jsonb('report').$type<(HubKey & { handshakeAt: string | null })[]>(),
  listVersion: bigint('list_version', { mode: 'number' }),
  listAppliedAt: ts('list_applied_at'),
  /** Unknown keys may be removed. Off until a NetPort owner has seen the list. */
  cleanup: boolean('cleanup').notNull().default(false),
  unknownKeys: jsonb('unknown_keys').$type<HubKey[]>().notNull().default([]),
  confirmedKeys: jsonb('confirmed_keys').$type<string[]>().notNull().default([]),
  /** Kept 30 days, so a key removed by mistake can be put back. */
  removedKeys: jsonb('removed_keys').$type<(HubKey & { at: string })[]>().notNull().default([]),
  updatedAt: updatedAt(),
});

/** One-time, short-lived tokens behind the "paste one line" router onboarding script. */
export const routerOnboardingTokens = pgTable(
  'router_onboarding_tokens',
  {
    id: pk(),
    tenantId: tenantRef(),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    fetchedAt: ts('fetched_at'),
    usedAt: ts('used_at'),
    createdById: uuid('created_by_id'),
    /** Set when the link introduces new keys for a router that already works. */
    credentialId: uuid('credential_id').references(() => routerCredentials.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('router_onboarding_tokens_credential_fk_idx').on(t.credentialId).where(sql`${t.credentialId} is not null`),
    index('router_onboarding_tokens_nas_id_fk_idx').on(t.nasId),uniqueIndex('router_onboarding_tokens_hash_uq').on(t.tokenHash), index('router_onboarding_tokens_nas_idx').on(t.tenantId, t.nasId)],
);

export interface WanStatus {
  name: string;
  up: boolean;
  rttMs?: number | null;
}

/** Router health samples pushed by the on-router scheduler (raw kept 30 days). */
export const routerHeartbeats = pgTable(
  'router_heartbeats',
  {
    id: pk(),
    tenantId: tenantRef(),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    receivedAt: ts('received_at').notNull().defaultNow(),
    uptimeSeconds: bigint('uptime_seconds', { mode: 'number' }),
    cpuLoad: real('cpu_load'),
    freeMemoryBytes: bigint('free_memory_bytes', { mode: 'number' }),
    version: text('version'),
    activePppoe: integer('active_pppoe'),
    activeHotspot: integer('active_hotspot'),
    wan: jsonb('wan').$type<WanStatus[]>(),
  },
  (t) => [
    index('router_heartbeats_nas_id_fk_idx').on(t.nasId),index('router_heartbeats_nas_time_idx').on(t.tenantId, t.nasId, t.receivedAt)],
);

export const serviceAccounts = pgTable(
  'service_accounts',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id),
    type: text('type').$type<'pppoe' | 'hotspot'>().notNull(),
    username: text('username').notNull(),
    /** Encrypted (not hashed): RADIUS CHAP/MS-CHAPv2 need the cleartext on the server. */
    passwordEnc: text('password_enc'),
    profile: text('profile'),
    status: text('status').$type<'active' | 'suspended'>().notNull().default('active'),
    /** Static IP handed out by RADIUS (Framed-IP-Address). */
    framedIp: text('framed_ip'),
    customFields: jsonb('custom_fields').$type<Record<string, string | number | boolean>>().notNull().default(sql`'{}'::jsonb`),
    externalRef: text('external_ref'),
    sourceSystem: text('source_system'),
    lastSyncedAt: ts('last_synced_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('service_accounts_nas_id_fk_idx').on(t.nasId),
    // RADIUS looks accounts up by username across the tenant's routers (roaming between NAS),
    // so a username is unique per tenant (MASTER_PLAN §24).
    uniqueIndex('service_accounts_tenant_user_uq').on(t.tenantId, t.username),
    index('service_accounts_customer_idx').on(t.customerId),
    index('service_accounts_suspended_idx').on(t.customerId).where(sql`${t.status} = 'suspended'`),
  ],
);

export type CpeAdapter = 'mikrotik_rest' | 'tr069_genieacs' | 'none';

export const routerCpes = pgTable(
  'router_cpes',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    vendor: text('vendor').$type<'mikrotik' | 'tplink' | 'huawei' | 'zte' | 'generic'>().notNull(),
    model: text('model').notNull().default(''),
    serial: text('serial').notNull().default(''),
    adapter: text('adapter').$type<CpeAdapter>().notNull().default('none'),
    managementIp: text('management_ip'),
    managementPort: integer('management_port'),
    managementUseTls: boolean('management_use_tls').notNull().default(true),
    apiUsername: text('api_username'),
    apiPasswordEnc: text('api_password_enc'),
    /** GenieACS device _id (OUI-ProductClass-Serial). */
    acsDeviceId: text('acs_device_id'),
    /** Interface/profile to target on MikroTik CPEs (e.g. wifi1 security profile name). */
    wifiInterface: text('wifi_interface'),
    ssid: text('ssid').notNull().default(''),
    firmware: text('firmware'),
    status: text('status').$type<'online' | 'offline' | 'unknown'>().notNull().default('unknown'),
    lastSeenAt: ts('last_seen_at'),
    lastPasswordChangeAt: ts('last_password_change_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('router_cpes_customer_id_fk_idx').on(t.customerId),uniqueIndex('router_cpes_customer_uq').on(t.tenantId, t.customerId)],
);

export type AccessAction = 'suspend' | 'restore' | 'set_profile' | 'set_wifi_password' | 'reboot';
export type AccessCommandStatus = 'queued' | 'running' | 'applied' | 'failed' | 'skipped';

export const accessCommands = pgTable(
  'access_commands',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    targetType: text('target_type').$type<'service_account' | 'router_cpe'>().notNull(),
    targetId: uuid('target_id').notNull(),
    action: text('action').$type<AccessAction>().notNull(),
    /** Encrypted JSON payload (e.g. new Wi-Fi password). Never returned to clients. */
    payloadEnc: text('payload_enc'),
    status: text('status').$type<AccessCommandStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestedByType: text('requested_by_type').$type<'staff' | 'subscriber' | 'system'>().notNull(),
    requestedById: uuid('requested_by_id'),
    result: jsonb('result').$type<Record<string, unknown>>(),
    appliedAt: ts('applied_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('access_commands_customer_id_fk_idx').on(t.customerId),
    uniqueIndex('access_commands_idem_uq').on(t.tenantId, t.idempotencyKey),
    index('access_commands_target_idx').on(t.tenantId, t.targetType, t.targetId, t.createdAt),
    index('access_commands_status_idx').on(t.status, t.createdAt),
    index('access_commands_failed_paid_idx').on(t.updatedAt).where(sql`${t.status} = 'failed' and ${t.action} in ('restore', 'set_profile')`),
  ],
);

export type RadiusTerminateCause = string;

/** Live and recent RADIUS sessions (accounting Start / Interim-Update / Stop). */
export const radiusSessions = pgTable(
  'radius_sessions',
  {
    id: pk(),
    tenantId: tenantRef(),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    serviceAccountId: uuid('service_account_id').references(() => serviceAccounts.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** Access-voucher session (no account). Vouchers are voided, never deleted. */
    voucherId: uuid('voucher_id'),
    acctSessionId: text('acct_session_id').notNull(),
    username: text('username').notNull(),
    framedIp: text('framed_ip'),
    /** Device MAC (Calling-Station-Id). */
    callingStationId: text('calling_station_id'),
    startedAt: ts('started_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    stoppedAt: ts('stopped_at'),
    sessionSeconds: integer('session_seconds').notNull().default(0),
    inputBytes: bigint('input_bytes', { mode: 'number' }).notNull().default(0),
    outputBytes: bigint('output_bytes', { mode: 'number' }).notNull().default(0),
    terminateCause: text('terminate_cause').$type<RadiusTerminateCause>(),
  },
  (t) => [
    index('radius_sessions_service_account_id_fk_idx').on(t.serviceAccountId),
    index('radius_sessions_nas_id_fk_idx').on(t.nasId),
    uniqueIndex('radius_sessions_nas_session_uq').on(t.tenantId, t.nasId, t.acctSessionId),
    index('radius_sessions_open_idx').on(t.tenantId, t.serviceAccountId).where(sql`${t.stoppedAt} is null`),
    index('radius_sessions_voucher_idx').on(t.tenantId, t.voucherId).where(sql`voucher_id is not null`),
    /** Online-now counts and the 24 h sparkline (accounting bumps updated_at). */
    index('radius_sessions_updated_idx').on(t.tenantId, t.updatedAt),
    /** Staff search by device MAC / IP. */
    index('radius_sessions_mac_idx').on(t.tenantId, t.callingStationId).where(sql`calling_station_id is not null`),
    index('radius_sessions_ip_idx').on(t.tenantId, t.framedIp).where(sql`framed_ip is not null`),
    index('radius_sessions_customer_time_idx').on(t.customerId, t.startedAt),
  ],
);

/**
 * Monthly usage kept for the account's life after raw sessions pass their retention
 * (§20: raw 12 months, aggregates forever). Months are Africa/Nairobi calendar months.
 */
export const customerUsageMonthly = pgTable(
  'customer_usage_monthly',
  {
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** First day of the month, YYYY-MM-01. */
    month: date('month').notNull(),
    sessions: integer('sessions').notNull().default(0),
    seconds: bigint('seconds', { mode: 'number' }).notNull().default(0),
    downloadBytes: bigint('download_bytes', { mode: 'number' }).notNull().default(0),
    uploadBytes: bigint('upload_bytes', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    index('customer_usage_monthly_customer_id_fk_idx').on(t.customerId),primaryKey({ columns: [t.tenantId, t.customerId, t.month] })],
);

export type DiscoveryStatus = 'pending' | 'receiving' | 'ready' | 'failed' | 'imported';

/**
 * Read-only discovery of a router already running another billing system (MASTER_PLAN §29).
 * The raw export holds every PPP password: it is stored encrypted and purged after retention.
 */
export const routerDiscoveries = pgTable(
  'router_discoveries',
  {
    id: pk(),
    tenantId: tenantRef(),
    /** Router the users will be served from after import (may be chosen at import time). */
    nasId: uuid('nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull(),
    status: text('status').$type<DiscoveryStatus>().notNull().default('pending'),
    expiresAt: ts('expires_at').notNull(),
    fetchedAt: ts('fetched_at'),
    expectedBytes: integer('expected_bytes'),
    rawEnc: text('raw_enc'),
    report: jsonb('report').$type<Record<string, unknown>>(),
    error: text('error'),
    importSummary: jsonb('import_summary').$type<Record<string, unknown>>(),
    createdById: uuid('created_by_id'),
    completedAt: ts('completed_at'),
    importedAt: ts('imported_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('router_discoveries_nas_id_fk_idx').on(t.nasId),
    uniqueIndex('router_discoveries_token_uq').on(t.tokenHash),
    index('router_discoveries_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('router_discoveries_raw_idx').on(t.completedAt).where(sql`raw_enc is not null`),
  ],
);

/** Upload chunks (base64) until the router calls finish; idempotent per part number. */
export const routerDiscoveryParts = pgTable(
  'router_discovery_parts',
  {
    discoveryId: uuid('discovery_id')
      .notNull()
      .references(() => routerDiscoveries.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    part: integer('part').notNull(),
    data: text('data').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.discoveryId, t.part] })],
);

export type IpPoolPurpose = 'customer_static' | 'infrastructure' | 'other';

/**
 * Address blocks the ISP hands out (IPAM). Customer addresses themselves live on
 * service_accounts.framed_ip (what RADIUS sends); a pool only says which block they come from.
 */
export const ipPools = pgTable(
  'ip_pools',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    /** IPv4 block, e.g. 41.90.12.0/26. */
    cidr: text('cidr').notNull(),
    gateway: text('gateway'),
    purpose: text('purpose').$type<IpPoolPurpose>().notNull().default('customer_static'),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    /** Addresses never handed out (routers, switches, broadcast is excluded automatically). */
    reserved: text('reserved').array().notNull().default(sql`'{}'::text[]`),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ip_pools_tenant_idx').on(t.tenantId)],
);
