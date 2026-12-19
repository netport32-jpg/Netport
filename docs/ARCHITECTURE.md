 # NetPort — Multi-Tenant SaaS Platform Architecture

 > Production architecture for a fault-tolerant ISP platform supporting **fully hosted**, **hybrid integrated**, and **dedicated enterprise** deployments.

 ---

 ## 1. Goals

 The platform must support three operating models without forking the product:

 1. **Fully hosted multi-tenant** — our standard SaaS deployment.
 2. **Hybrid integration** — our app remains the system of engagement while selected customer, billing, router, or payment data is sourced from external ISP systems.
 3. **Dedicated enterprise deployment** — premium tenants can run on isolated infrastructure and databases with the same application contracts.

 The platform always retains a **core application database** for:

 - users and authentication references
 - RBAC and staff roles
 - notifications
 - vouchers and campaigns
 - referrals
 - support workflows and feedback
 - analytics and audit logs
 - tenant configuration and integration metadata

 External systems may provide or override:

 - customer master data
 - billing balances and invoices
 - router/CPE management
 - payment reconciliation
 - network/service status

 ---

 ## 2. Deployment Topology

 ### 2.1 Application tiers

 ```text
 Internet
   ↓
 CDN / WAF
   ↓
 Global load balancer
   ↓
 App instances (stateless web/API workers, multi-instance)
   ↓
 Job workers / schedulers
   ↓
 Managed PostgreSQL + Redis + object storage + observability stack
 ```

 ### 2.2 Fault tolerance model

 - **Stateless app instances** run behind a load balancer with horizontal scaling.
 - **Managed PostgreSQL** runs with automated backups, point-in-time recovery, standby failover, and cross-zone replication where available.
 - **Redis** is used for cache, rate limiting, job coordination, idempotency keys, and circuit breaker state snapshots when needed.
 - **Background workers** run separately from request-serving instances so sync jobs and retries do not impact latency.
 - **Object storage** stores exports, receipts, attachments, and generated artifacts.
 - **Health checks** remove unhealthy instances from rotation automatically.

 ### 2.3 High availability baseline

 For production:

 - minimum **2 app instances** across zones
 - minimum **2 worker instances** across zones
 - managed PostgreSQL with **automatic failover**
 - nightly full backup + PITR enabled
 - monitoring and alerting on DB replication lag, error rate, queue depth, and sync failures

 ---

 ## 3. Tenancy Strategy

 ### 3.1 Control plane vs tenant data plane

 The platform is split into:

 #### Control plane (always owned by us)

 Shared operational metadata for all tenants:

 - tenant registry
 - tenant routing
 - plan/subscription of tenant account
 - deployment mode (`hosted`, `hybrid`, `dedicated`)
 - feature flags
 - integration definitions and secrets references
 - billing source-of-truth selection per domain
 - observability metadata

 #### Core application plane (always present)

 App-owned product data used by every tenant:

 - auth-linked users
 - staff roles and permissions
 - notifications
 - vouchers
 - campaigns
 - referrals
 - tickets, ticket events, feedback
 - audit logs
 - analytics aggregates

 #### External domain plane (optional per tenant)

 Tenant-specific integrations used when the tenant already has existing systems:

 - CRM/customer master
 - billing/ERP
 - router orchestration / ACS / vendor APIs
 - payment provider reconciliation
 - outage/network monitoring

 ### 3.2 Isolation model by tier

 #### Default: schema-based isolation

 Initial SaaS model:

 - one PostgreSQL cluster
 - one database per environment
 - one schema per tenant for tenant-owned operational data where isolation is needed
 - shared `core`/`platform` schemas for global metadata

 Recommended schema pattern:

 - `platform.*` → tenant registry, deployment metadata, feature flags, integration configs
 - `core.*` → app-level shared tables with `tenant_id` partitioning where global analysis is useful
 - `tenant_{slug}.*` → tenant-isolated operational tables when strict schema separation is preferred

 In practice, use a **hybrid pattern**:

 - keep **platform-wide product tables** centralized when they benefit from shared tooling and analytics
 - place **tenant-owned operational mirrors/cache tables** in per-tenant schemas
 - enforce tenant scoping in the service layer and, where supported, database policies

 #### Premium: dedicated database isolation

 Premium tenants can be moved to:

 - dedicated PostgreSQL database on the same cluster, or
 - dedicated cluster/instance for enterprise isolation

 The app resolves tenant connection info through the tenant registry, so the application contract does not change.

 ### 3.3 Tenant routing contract

 Every request resolves a `TenantContext` before business logic runs:

 ```ts
 type DeploymentMode = "hosted" | "hybrid" | "dedicated";

 interface TenantContext {
   tenantId: string;
   tenantSlug: string;
   deploymentMode: DeploymentMode;
   appDatabaseKey: string;
   externalSystems: {
     customers?: "core" | "postgres" | "mysql" | "mongo" | "api";
     billing?: "core" | "postgres" | "mysql" | "mongo" | "api";
     routers?: "core" | "mikrotik" | "tplink" | "api";
     payments?: "core" | "api";
   };
   featureFlags: Record<string, boolean>;
 }
 ```

 This context is injected into repositories, adapters, jobs, and audit logging.

 ---

 ## 4. Data Model Ownership

 ### 4.1 Always core/app-owned

 These domains always remain in the application database even when the tenant integrates external systems:

 - users
 - staff / RBAC
 - notifications
 - vouchers
 - campaigns
 - referrals
 - app analytics
 - feedback and CSAT/NPS
 - audit logs
 - app configuration

 ### 4.2 Domain-pluggable

 These domains can be served from core DB, cached locally, or delegated to external adapters:

 - customer profile
 - account status
 - subscriptions / plans
 - balances / invoices
 - payments and reconciliation status
 - tickets (if enterprise wants external ITSM linkage)
 - router/CPE inventory and command execution

 ### 4.3 System-of-record pattern

 For each pluggable domain, define per tenant:

 - `SOURCE_OF_RECORD`: `core | external`
 - `SYNC_MODE`: `pull | push | bi_directional | on_demand`
 - `CACHE_STRATEGY`: `none | read_through | materialized_mirror`

 Example:

 - customer auth and app profile stay in `core`
 - billing balance comes from external MySQL
 - router commands go to vendor/API adapter
 - app notifications and vouchers still live in `core`

 ---

 ## 5. Adapter Architecture

 ### 5.1 Design principle

 The UI and application services must never directly depend on a vendor DB, router vendor, or tenant-specific API. They depend on **standard domain interfaces** and resolve the appropriate adapter at runtime.

 ### 5.2 Required domain interfaces

 ```ts
 interface CustomerGateway {
   getCustomerById(ctx: TenantContext, customerId: string): Promise<CustomerRecord | null>;
   getCustomerByAccountNumber(ctx: TenantContext, accountNumber: string): Promise<CustomerRecord | null>;
   searchCustomers(ctx: TenantContext, query: CustomerQuery): Promise<CustomerRecord[]>;
 }

 interface ProfileGateway {
   getProfile(ctx: TenantContext, customerId: string): Promise<CustomerProfile>;
   updateProfile(ctx: TenantContext, customerId: string, input: UpdateProfileInput): Promise<CustomerProfile>;
 }

 interface PaymentGateway {
   getBalance(ctx: TenantContext, customerId: string): Promise<CustomerBalance>;
   listPayments(ctx: TenantContext, customerId: string): Promise<PaymentRecord[]>;
   initiatePayment(ctx: TenantContext, input: PaymentInitiationInput): Promise<PaymentInitResult>;
   reconcilePayment(ctx: TenantContext, providerRef: string): Promise<PaymentReconciliationResult>;
 }

 interface TicketGateway {
   listTickets(ctx: TenantContext, customerId: string): Promise<TicketRecord[]>;
   createTicket(ctx: TenantContext, input: CreateTicketInput): Promise<TicketRecord>;
   updateTicket(ctx: TenantContext, input: UpdateTicketInput): Promise<TicketRecord>;
 }
 ```

 ### 5.3 Adapter types

 Implement adapters for:

 - `CorePostgresAdapter`
 - `ExternalPostgresAdapter`
 - `ExternalMySqlAdapter`
 - `ExternalMongoAdapter`
 - `ExternalApiAdapter`
 - vendor-specific router adapters (`MikroTik`, `TP-Link`, `Huawei`, `ZTE`, custom ISP API)

 ### 5.4 Adapter resolution

 A domain registry selects the adapter per tenant and domain:

 ```ts
 interface IntegrationRegistry {
   customers(ctx: TenantContext): CustomerGateway;
   profiles(ctx: TenantContext): ProfileGateway;
   payments(ctx: TenantContext): PaymentGateway;
   tickets(ctx: TenantContext): TicketGateway;
   routers(ctx: TenantContext): RouterGateway;
 }
 ```

 No controller or React screen should know whether data came from PostgreSQL, MySQL, MongoDB, or an HTTP API.

 ---

 ## 6. Reliability Patterns

 Every external integration must be wrapped with resilience controls.

 ### 6.1 Timeouts

 Default per outbound request:

 - read requests: **2–5s** depending on domain criticality
 - write/command requests: **5–10s**
 - background sync tasks: explicit long-running worker timeout, never request-path blocking

 ### 6.2 Retries

 Use bounded retries only for transient faults:

 - exponential backoff with jitter
 - retry on connect timeout, 429, 502, 503, 504
 - never blindly retry non-idempotent writes without idempotency keys

 ### 6.3 Circuit breakers

 Circuit breakers should exist per:

 - tenant
 - integration
 - domain
 - endpoint/operation class

 Example key:

 - `tenant:acme | billing:mysql-prod | operation:getBalance`

 States:

 - `closed`
 - `open`
 - `half_open`

 When open:

 - serve stale cached data where safe
 - show degraded-state UI messaging
 - emit alerts
 - enqueue recovery probes in worker layer

 ### 6.4 Fallback behavior

 - **Customer/profile reads** → serve cached/mirrored data if external system is unavailable.
 - **Billing reads** → show last successful sync timestamp and mark values as delayed.
 - **Router commands** → do not fake success; return queued/failed/pending explicitly.
 - **Payment reconciliation** → rely on webhook replay and async reconciliation job.
 - **Ticket writes** → persist in core DB first if core is source-of-engagement, then forward externally async when configured.

 ---

 ## 7. Background Sync and Job Architecture

 Background jobs are mandatory for hybrid and dedicated enterprise modes.

 ### 7.1 Job categories

 1. **Inbound sync** — pull customers, plans, balances, invoices, router inventory from external systems.
 2. **Outbound sync** — push tickets, notes, status changes, or campaign events to client systems.
 3. **Reconciliation** — payments, webhook retries, referral rewards, voucher redemptions.
 4. **Maintenance** — analytics rollups, archive old audit data, expire feedback requests.
 5. **Health probes** — test adapter connectivity and measure latency/error rate.

 ### 7.2 Sync principles

 - all jobs are **idempotent**
 - every external record keeps `external_id`, `source_system`, `synced_at`, `sync_status`, `sync_error`
 - use **cursor-based sync** where possible (`updated_since`, incrementing ids, change tokens)
 - support **full re-sync** and **tenant-scoped replay**
 - dead-letter failed jobs after retry exhaustion

 ### 7.3 Recommended worker queues

 Separate queues by latency sensitivity:

 - `critical-payments`
 - `customer-sync`
 - `billing-sync`
 - `router-commands`
 - `analytics-rollups`
 - `notifications`

 ---

 ## 8. Observability, Monitoring, and Alerts

 ### 8.1 Required telemetry

 Collect:

 - structured logs with `tenant_id`, `request_id`, `adapter`, `operation`
 - metrics for latency, throughput, retry count, circuit state, queue lag, webhook failure rate
 - traces across API request → adapter call → DB query → background job

 ### 8.2 Alerting baselines

 Alert on:

 - tenant error rate above threshold
 - adapter timeout spikes
 - circuit breaker open duration
 - payment webhook failures
 - queue backlog and worker saturation
 - PostgreSQL failover events / replication lag
 - backup failures
 - sync staleness beyond SLA

 ### 8.3 Tenant-aware dashboards

 Dashboards should provide:

 - platform-wide health
 - per-tenant health score
 - per-integration availability
 - sync freshness by domain
 - degraded-mode incidents and resolution timeline

 ---

 ## 9. Upgrade Path to Dedicated Databases

 Premium tenants must be upgradeable without reworking the product.

 ### 9.1 Migration path

 1. freeze tenant writes briefly or run dual-write window
 2. snapshot tenant data from shared environment
 3. restore into dedicated database/schema
 4. update tenant registry connection metadata
 5. warm caches and run parity checks
 6. switch traffic by tenant routing rule
 7. monitor error budget and rollback if needed

 ### 9.2 Compatibility requirement

 Dedicated tenants must use:

 - the same domain interfaces
 - the same app services
 - the same admin UI
 - the same event and audit contracts

 Only infrastructure bindings and connection resolution change.

 ---

 ## 10. Recommended Core Schemas

 ### `platform`

 - `tenants`
 - `tenant_deployments`
 - `tenant_features`
 - `integration_endpoints`
 - `integration_credentials_refs`
 - `integration_health`
 - `tenant_domain_sources`

 ### `core`

 - auth-linked app users
 - staff roles and role assignments
 - notifications
 - vouchers and redemptions
 - campaigns and campaign events
 - referrals and rewards
 - ticket workflows and feedback
 - audit logs
 - analytics summaries

 ### `tenant_*`

 Optional tenant-isolated mirrored/cached tables:

 - customer snapshots
 - billing snapshots
 - invoice snapshots
 - router inventory snapshots
 - external sync checkpoints

 ---

 ## 11. Request Flow Examples

 ### 11.1 Hosted tenant, balance lookup

 1. user authenticates
 2. tenant context resolved
 3. payment gateway resolves to `CorePostgresAdapter`
 4. balance returned from app DB
 5. analytics + audit logged in core DB

 ### 11.2 Hybrid tenant, customer + billing split

 1. user authenticates against app
 2. tenant context shows `customers=api`, `billing=mysql`, `notifications=core`
 3. profile screen calls customer adapter + payment adapter
 4. failures use circuit breaker + stale cache fallback
 5. app still records notification state, vouchers, feedback, and analytics locally

 ### 11.3 Dedicated enterprise tenant

 1. request resolves to dedicated tenant deployment metadata
 2. app opens tenant-specific DB pool
 3. core product modules still work through identical interfaces
 4. shared control-plane metadata continues to track health, routing, and entitlements

 ---

 ## 12. Non-Negotiable Engineering Rules

 - never couple controllers directly to vendor schemas
 - every domain integration goes through typed interfaces
 - every external call has timeout, retry policy, and circuit breaker protection
 - every sync process is idempotent and replayable
 - every record written from external systems carries provenance metadata
 - core application capabilities remain available even when external systems degrade
 - tenant upgrade from shared to dedicated must be a routing/configuration concern, not a product rewrite

 ---

 ## 13. Recommended Next Build Steps

 1. Introduce `TenantContext` and `IntegrationRegistry` abstractions in backend contracts.
 2. Add `platform.tenants`, `platform.tenant_deployments`, and `platform.tenant_domain_sources` to the schema.
 3. Define adapter interfaces for customer/profile/payment/ticket/router domains.
 4. Add integration health tracking and circuit breaker state model.
 5. Add sync job specs and idempotency conventions.
 6. Separate core app-owned tables from external-domain mirror tables.
