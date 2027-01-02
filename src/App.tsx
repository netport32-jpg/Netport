import { SETTINGS_PARTS } from "@/lib/rbac";
import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { isApiError } from "@/lib/api";
import { Loader2 } from "lucide-react";

import { SITE } from "@/config/site";
import { PUBLIC_GUIDES } from "@/site/pages";
import { dropStaticCopy } from "@/site/head";
import NotFound from "./pages/NotFound.tsx";

import { RedirectIfSignedIn, RequireRole, SessionGate } from "@/components/auth/guards";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { AdminRoute } from "@/components/auth/AdminRoute";
import { PublicRoute } from "@/components/auth/PublicRoute";
import { PlatformOwnerRoute } from "@/components/auth/PlatformOwnerRoute";
import { PermissionRoute } from "@/components/auth/PermissionRoute";
import { SEE_INCIDENTS } from "@/lib/incidents-api";
import { SEE_COMPENSATION, SEE_JOBS } from "@/lib/operations-api";

import { useBranding } from "@/hooks/use-branding";
import { isTenantSurface } from "@/lib/tenant-host";
import { useTenantPwa } from "@/hooks/use-tenant-pwa";

const Index = lazy(() => import("@/pages/Index"));
const PrivacyPage = lazy(() => import("@/pages/legal/PrivacyPage"));
const TermsPage = lazy(() => import("@/pages/legal/TermsPage"));
const RefundsPage = lazy(() => import("@/pages/legal/RefundsPage"));
const ProcessingPage = lazy(() => import("@/pages/legal/ProcessingPage"));
const SecurityPage = lazy(() => import("@/pages/legal/SecurityPage"));
const PlatformRecordsPage = lazy(() => import("@/pages/platform/PlatformRecordsPage"));
const PricingPage = lazy(() => import("@/site/ProductPages").then((m) => ({ default: m.PricingPage })));
const MpesaPage = lazy(() => import("@/site/ProductPages").then((m) => ({ default: m.MpesaPage })));
const MikrotikPage = lazy(() => import("@/site/ProductPages").then((m) => ({ default: m.MikrotikPage })));
const HotspotPage = lazy(() => import("@/site/ProductPages").then((m) => ({ default: m.HotspotPage })));
const AboutPage = lazy(() => import("@/site/ProductPages").then((m) => ({ default: m.AboutPage })));
const GuidesPage = lazy(() => import("@/site/GuidePages").then((m) => ({ default: m.GuidesPage })));
const GuidePage = lazy(() => import("@/site/GuidePages").then((m) => ({ default: m.GuidePage })));
const IspLegalPage = lazy(() => import("@/pages/IspLegalPage"));
const PayReturnPage = lazy(() => import("@/pages/PayReturnPage"));
const LoginPage = lazy(() => import("@/pages/auth/LoginPage"));
const VerifyOtpPage = lazy(() => import("@/pages/auth/VerifyOtpPage"));
const StaffLoginPage = lazy(() => import("@/pages/auth/StaffLoginPage"));
const SignupPage = lazy(() => import("@/pages/auth/SignupPage"));
const AcceptInvitePage = lazy(() => import("@/pages/auth/AcceptInvitePage"));
const ForgotPasswordPage = lazy(() => import("@/pages/auth/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("@/pages/auth/ResetPasswordPage"));
const SetPasswordPage = lazy(() => import("@/pages/auth/SetPasswordPage"));
const VerifyEmailPage = lazy(() => import("@/pages/auth/VerifyEmailPage"));
const ConnectPage = lazy(() => import("@/pages/public/ConnectPage"));
const TrackPage = lazy(() => import("@/pages/public/TrackPage"));
const AuthLayout = lazy(() => import("@/components/auth/AuthLayout").then((m) => ({ default: m.AuthLayout })));

const CustomerLayout = lazy(() =>
  import("@/components/customer/CustomerLayout").then((m) => ({ default: m.CustomerLayout })),
);
const DashboardPage = lazy(() => import("@/pages/app/DashboardPage"));
const SubscriptionPage = lazy(() => import("@/pages/app/SubscriptionPage"));
const PaymentsPage = lazy(() => import("@/pages/app/PaymentsPage"));
const SupportPage = lazy(() => import("@/pages/app/SupportPage"));
const ProfilePage = lazy(() => import("@/pages/app/ProfilePage"));
const MovingPage = lazy(() => import("./pages/app/MovingPage"));
const NotificationsPage = lazy(() => import("@/pages/app/NotificationsPage"));
const ReferralsPage = lazy(() => import("@/pages/app/ReferralsPage"));
const RouterPage = lazy(() => import("@/pages/app/RouterPage"));
const UsagePage = lazy(() => import("@/pages/app/UsagePage"));
const ChatPage = lazy(() => import("@/pages/app/ChatPage"));

const AdminLayout = lazy(() => import("@/components/admin/AdminLayout").then((m) => ({ default: m.AdminLayout })));
const AdminTodayPage = lazy(() => import("@/pages/admin/AdminTodayPage"));
const AdminHome = lazy(() => import("@/components/admin/AdminHome"));
const AdminQueuePage = lazy(() => import("@/pages/admin/AdminQueuePage"));
const AdminApprovalsPage = lazy(() => import("@/pages/admin/AdminApprovalsPage"));
const AccountSecurityPage = lazy(() => import("@/pages/account/AccountSecurityPage"));
const SessionTimeout = lazy(() => import("@/components/security/SessionTimeout").then((m) => ({ default: m.SessionTimeout })));
const GoogleReturnPage = lazy(() => import("@/pages/auth/GoogleReturnPage"));
const StepUpDialog = lazy(() => import("@/components/security/StepUpDialog").then((m) => ({ default: m.StepUpDialog })));
const AdminBulkChangesPage = lazy(() => import("@/pages/admin/AdminBulkChangesPage"));
const AdminCustomersPage = lazy(() => import("@/pages/admin/AdminCustomersPage"));
const AdminRequestsPage = lazy(() => import("@/pages/admin/AdminRequestsPage"));
const AdminCustomerDetailPage = lazy(() => import("@/pages/admin/AdminCustomerDetailPage"));
const AdminPlansPage = lazy(() => import("@/pages/admin/AdminPlansPage"));
const AdminDocumentsPage = lazy(() => import("@/pages/admin/AdminDocumentsPage"));
const AdminTaxPage = lazy(() => import("@/pages/admin/AdminTaxPage"));
const PlatformTaxPage = lazy(() => import("@/pages/platform/PlatformTaxPage"));
const AdminExpensesPage = lazy(() => import("@/pages/admin/AdminExpensesPage"));
const AdminDevelopersPage = lazy(() => import("@/pages/admin/AdminDevelopersPage"));
const AdminDataPage = lazy(() => import("@/pages/admin/AdminDataPage"));
const AdminPortalPage = lazy(() => import("@/pages/admin/AdminPortalPage"));
const ResellerLoginPage = lazy(() => import("@/pages/reseller/ResellerLoginPage"));
const ResellerLayout = lazy(() => import("@/pages/reseller/ResellerLayout").then((m) => ({ default: m.ResellerLayout })));
const ResellerHomePage = lazy(() => import("@/pages/reseller/ResellerPages").then((m) => ({ default: m.ResellerHomePage })));
const ResellerBuyPage = lazy(() => import("@/pages/reseller/ResellerPages").then((m) => ({ default: m.ResellerBuyPage })));
const ResellerStockPage = lazy(() => import("@/pages/reseller/ResellerPages").then((m) => ({ default: m.ResellerStockPage })));
const ResellerActivityPage = lazy(() => import("@/pages/reseller/ResellerPages").then((m) => ({ default: m.ResellerActivityPage })));
const AdminWifiVouchersPage = lazy(() => import("@/pages/admin/AdminWifiVouchersPage"));
const AdminImportPage = lazy(() => import("@/pages/admin/AdminImportPage"));
const AdminResellersPage = lazy(() => import("@/pages/admin/AdminResellersPage"));
const AdminPaymentsPage = lazy(() => import("@/pages/admin/AdminPaymentsPage"));
const AdminSmartTicketsPage = lazy(() => import("@/pages/admin/AdminSmartTicketsPage"));
const AdminBroadcastsPage = lazy(() => import("@/pages/admin/AdminBroadcastsPage"));
const AdminAnalyticsPage = lazy(() => import("@/pages/admin/AdminAnalyticsPage"));
const AdminTeamPage = lazy(() => import("@/pages/admin/AdminTeamPage"));
const AdminAgentSalesPage = lazy(() => import("@/pages/admin/AdminAgentSalesPage"));
const AdminDevicesPage = lazy(() => import("@/pages/admin/AdminDevicesPage"));
const AdminNetworkMapPage = lazy(() => import("@/pages/admin/AdminNetworkMapPage"));
const AdminEquipmentPage = lazy(() => import("@/pages/admin/AdminEquipmentPage"));
const AdminSettingsPage = lazy(() => import("@/pages/admin/AdminSettingsPage"));
const AdminVouchersPage = lazy(() => import("@/pages/admin/AdminVouchersPage"));
const AdminStaffPage = lazy(() => import("@/pages/admin/AdminStaffPage"));
const AdminRolesPage = lazy(() => import("@/pages/admin/AdminRolesPage"));
const AdminAuditPage = lazy(() => import("@/pages/admin/AdminAuditPage"));
const AdminCampaignsPage = lazy(() => import("@/pages/admin/AdminCampaignsPage"));
const AdminTemplatesPage = lazy(() => import("@/pages/admin/AdminTemplatesPage"));
const AdminFeedbackPage = lazy(() => import("@/pages/admin/AdminFeedbackPage"));
const AdminReferralsPage = lazy(() => import("@/pages/admin/AdminReferralsPage"));
const AdminRoutersPage = lazy(() => import("@/pages/admin/AdminRoutersPage"));
const AdminIncidentsPage = lazy(() => import("@/pages/admin/AdminIncidentsPage"));
const AdminJobsPage = lazy(() => import("@/pages/admin/AdminJobsPage"));
const AdminCompensationPage = lazy(() => import("@/pages/admin/AdminCompensationPage"));
const AdminCompliancePage = lazy(() => import("@/pages/admin/AdminCompliancePage"));
const AdminRouterUpdatesPage = lazy(() => import("@/pages/admin/AdminRouterUpdatesPage"));
const AdminInboxPage = lazy(() => import("@/pages/admin/AdminInboxPage"));
const AdminAssistantPage = lazy(() => import("@/pages/admin/AdminAssistantPage"));
const AdminIpAddressesPage = lazy(() => import("@/pages/admin/AdminIpAddressesPage"));
const AdminNetportFeedbackPage = lazy(() => import("@/pages/admin/AdminNetportFeedbackPage"));
const AdminDocsPage = lazy(() => import("@/pages/admin/AdminDocsPage"));
const AdminBillingPage = lazy(() => import("@/pages/admin/AdminBillingPage"));
const AdminSmsCreditsPage = lazy(() => import("@/pages/admin/AdminSmsCreditsPage"));
const AdminMessagesPage = lazy(() => import("@/pages/admin/AdminMessagesPage"));

const PlatformLayout = lazy(() => import("@/components/platform/PlatformLayout").then((m) => ({ default: m.PlatformLayout })));
const PlatformOverviewPage = lazy(() => import("@/pages/platform/PlatformOverviewPage"));
const PlatformBusinessPage = lazy(() => import("@/pages/platform/PlatformBusinessPage"));
const PlatformTenantsPage = lazy(() => import("@/pages/platform/PlatformTenantsPage"));
const PlatformTenantDetailPage = lazy(() => import("@/pages/platform/PlatformTenantDetailPage"));
const PlatformBillingPage = lazy(() => import("@/pages/platform/PlatformBillingPage"));
const PlatformReceivingPage = lazy(() => import("@/pages/platform/PlatformReceivingPage"));
const PlatformAssistantPage = lazy(() => import("@/pages/platform/PlatformAssistantPage"));
const PlatformMessagingPage = lazy(() => import("@/pages/platform/PlatformMessagingPage"));
const PlatformPlansPage = lazy(() => import("@/pages/platform/PlatformPlansPage"));
const PlatformAuditPage = lazy(() => import("@/pages/platform/PlatformAuditPage"));
const PlatformTeamPage = lazy(() => import("@/pages/platform/PlatformTeamPage"));
const PlatformFeedbackPage = lazy(() => import("@/pages/platform/PlatformFeedbackPage"));
const PlatformSecurityPage = lazy(() => import("@/pages/platform/PlatformSecurityPage"));
const PlatformDocsPage = lazy(() => import("@/pages/platform/PlatformDocsPage"));
const InstallPage = lazy(() => import("@/pages/public/InstallPage"));
const StatusPage = lazy(() => import("@/pages/public/StatusPage"));
const PlatformHealthPage = lazy(() => import("@/pages/platform/PlatformHealthPage"));
const PlatformStatusPage = lazy(() => import("@/pages/platform/PlatformStatusPage"));
const WhatsNewPage = lazy(() => import("@/components/shared/WhatsNew"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => count < 1 && !(isApiError(err) && err.status >= 400 && err.status < 500),
    },
  },
});

function RouteFallback() {
  return (
    <div className="grid min-h-screen place-items-center" role="status" aria-label="Loading">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}

/** NetPort's own pages exist on NetPort's address only: an ISP's portal never shows them. */
const netportOnly = (page: React.ReactNode) => (isTenantSurface() ? <NotFound /> : page);

/** Another page than the one that arrived ready-made: its copy must not stay on top. */
function StaticCopyGuard() {
  const { pathname } = useLocation();
  const first = useRef(pathname);
  useLayoutEffect(() => {
    if (pathname !== first.current || isTenantSurface()) dropStaticCopy();
  }, [pathname]);
  return null;
}

/** Keeps the active tenant's branding (colors, app name) in sync with the DOM. */
function BrandingBoot({ children }: { children: React.ReactNode }) {
  const { tenant, branding } = useBranding();
  const { pathname, search } = useLocation();
  useTenantPwa({
    slug: tenant?.slug,
    appName: branding?.appName || tenant?.name,
    themeColor: branding?.primaryColor,
    logoUrl: branding?.logoUrl,
    pathname,
    search,
  });
  return <>{children}</>;
}

const App = () => (
  <ThemeProvider>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <StaticCopyGuard />
          {/* Sensitive actions answer STEP_UP_REQUIRED; this prompt confirms and retries them. */}
          <Suspense fallback={null}>
            <StepUpDialog />
            <SessionTimeout />
          </Suspense>
          <SessionGate>
            <BrandingBoot>
              <Suspense fallback={<RouteFallback />}>
              <Routes>
              <Route path="/" element={<Index />} />

              {/* The public website: each path is also in src/site/pages.ts, which the build turns into full pages. */}
              <Route path="/pricing" element={netportOnly(<PricingPage />)} />
              <Route path="/mpesa-billing" element={netportOnly(<MpesaPage />)} />
              <Route path="/mikrotik-billing" element={netportOnly(<MikrotikPage />)} />
              <Route path="/hotspot-billing" element={netportOnly(<HotspotPage />)} />
              <Route path="/about" element={netportOnly(<AboutPage />)} />
              <Route path="/guides" element={netportOnly(<GuidesPage />)} />
              {PUBLIC_GUIDES.map((slug) => (
                <Route key={slug} path={`/guides/${slug}`} element={netportOnly(<GuidePage slug={slug} />)} />
              ))}
              <Route path="/join/:code" element={<ConnectPage />} />
              <Route path="/connect" element={<ConnectPage />} />
              <Route path="/track/:token" element={<TrackPage />} />
              <Route path="/status" element={<Suspense fallback={<RouteFallback />}><StatusPage /></Suspense>} />
              <Route path="/status/netport" element={<Suspense fallback={<RouteFallback />}><StatusPage /></Suspense>} />
              <Route path="/legal/privacy" element={<PrivacyPage />} />
              <Route path="/legal/terms" element={<TermsPage />} />
              <Route path="/legal/security" element={<SecurityPage />} />
              {/* Drafts have no public page: /legal/… answers "not found" until the document is in force. */}
              {SITE.inForce.refunds && <Route path="/legal/refunds" element={<RefundsPage />} />}
              {SITE.inForce.processing && <Route path="/legal/data-processing" element={<ProcessingPage />} />}
              <Route path="/pay/return" element={<PayReturnPage />} />
              <Route path="/terms" element={<IspLegalPage doc="terms" />} />
              <Route path="/privacy" element={<IspLegalPage doc="privacy" />} />
              <Route path="/refunds" element={<IspLegalPage doc="refunds" />} />
              <Route path="/complaints" element={<IspLegalPage doc="complaints" />} />
              <Route path="/outage-credit" element={<IspLegalPage doc="outageCredit" />} />
              <Route path="/signup" element={<Navigate to="/auth/signup" replace />} />
              <Route path="/login" element={<Navigate to={isTenantSurface() ? "/auth/login" : "/auth/staff"} replace />} />
              <Route path="/install" element={<Suspense fallback={<RouteFallback />}><InstallPage /></Suspense>} />

              {/* Auth screens bounce signed-in users to their own home. */}
              <Route
                path="/auth"
                element={
                  <PublicRoute>
                    <AuthLayout />
                  </PublicRoute>
                }
              >
                <Route index element={<Navigate to="login" replace />} />
                <Route path="login" element={<LoginPage />} />
                <Route path="verify" element={<VerifyOtpPage />} />
                <Route path="staff" element={<StaffLoginPage variant="staff" />} />
                <Route path="platform" element={<StaffLoginPage variant="platform" />} />
                <Route path="signup" element={<SignupPage />} />
                <Route path="forgot-password" element={<ForgotPasswordPage />} />
              </Route>

              {/* Token links from emails work whether or not someone is signed in on this browser. */}
              <Route path="/auth" element={<AuthLayout />}>
                <Route path="accept-invite" element={<AcceptInvitePage />} />
                <Route path="google" element={<GoogleReturnPage />} />
                <Route path="reset-password" element={<ResetPasswordPage />} />
                <Route path="set-password" element={<SetPasswordPage />} />
                <Route path="verify-email" element={<VerifyEmailPage />} />
              </Route>

              {/* Reseller app (Wi-Fi voucher sellers) — lazy-loaded */}
              <Route path="/reseller/login" element={<RedirectIfSignedIn><Suspense fallback={<RouteFallback />}><ResellerLoginPage /></Suspense></RedirectIfSignedIn>} />
              <Route
                path="/reseller"
                element={
                  <RequireRole role="reseller">
                    <Suspense fallback={<RouteFallback />}>
                      <ResellerLayout />
                    </Suspense>
                  </RequireRole>
                }
              >
                <Route index element={<ResellerHomePage />} />
                <Route path="buy" element={<ResellerBuyPage />} />
                <Route path="stock" element={<ResellerStockPage />} />
                <Route path="activity" element={<ResellerActivityPage />} />
              </Route>

              {/* Subscriber portal — lazy-loaded */}
              <Route
                path="/app"
                element={
                  <ProtectedRoute>
                    <Suspense fallback={<RouteFallback />}>
                      <CustomerLayout />
                    </Suspense>
                  </ProtectedRoute>
                }
              >
                <Route index element={<DashboardPage />} />
                <Route path="subscription" element={<SubscriptionPage />} />
                <Route path="payments" element={<PaymentsPage />} />
                <Route path="support" element={<SupportPage />} />
                <Route path="profile" element={<ProfilePage />} />
                <Route path="moving" element={<MovingPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="referrals" element={<ReferralsPage />} />
                <Route path="router" element={<RouterPage />} />
                <Route path="usage" element={<UsagePage />} />
                <Route path="chat" element={<ChatPage />} />
                <Route path="help" element={<Navigate to="/app/support" replace />} />
              </Route>

              {/* ISP staff console — lazy-loaded */}
              <Route
                path="/admin"
                element={
                  <AdminRoute>
                    <Suspense fallback={<RouteFallback />}>
                      <AdminLayout />
                    </Suspense>
                  </AdminRoute>
                }
              >
                <Route index element={<AdminHome />} />
                <Route path="queue" element={<PermissionRoute permission="customers.search"><AdminQueuePage /></PermissionRoute>} />
                <Route path="finance" element={<PermissionRoute permission="payments.view"><AdminTodayPage focus="money" /></PermissionRoute>} />
                <Route path="money" element={<Navigate to="/admin/finance" replace />} />
                <Route path="network" element={<PermissionRoute permission="network.view"><AdminTodayPage focus="network" /></PermissionRoute>} />
                <Route path="approvals" element={<PermissionRoute permission={["customers.extend", "payments.approve"]} any><AdminApprovalsPage /></PermissionRoute>} />
                <Route path="security" element={<AccountSecurityPage />} />
                <Route path="customers" element={<PermissionRoute permission="customers.view"><AdminCustomersPage /></PermissionRoute>} />
                <Route path="customers/changes" element={<PermissionRoute permission="customers.bulk"><AdminBulkChangesPage /></PermissionRoute>} />
                <Route path="customers/changes/:id" element={<PermissionRoute permission="customers.bulk"><AdminBulkChangesPage /></PermissionRoute>} />
                <Route path="customers/import" element={<PermissionRoute permission="customers.import"><AdminImportPage /></PermissionRoute>} />
                <Route path="customers/:id" element={<PermissionRoute permission="customers.search"><AdminCustomerDetailPage /></PermissionRoute>} />
                <Route path="requests" element={<PermissionRoute any permission={["requests.manage", "customers.view"]}><AdminRequestsPage /></PermissionRoute>} />
                <Route path="plans" element={<PermissionRoute permission="plans.view"><AdminPlansPage /></PermissionRoute>} />
                <Route path="portal" element={<PermissionRoute permission="portal.manage"><AdminPortalPage /></PermissionRoute>} />
                <Route path="wifi-vouchers" element={<PermissionRoute permission="access_codes.view"><AdminWifiVouchersPage /></PermissionRoute>} />
                <Route path="resellers" element={<PermissionRoute permission="resellers.view"><AdminResellersPage /></PermissionRoute>} />
                <Route path="resellers/sales" element={<PermissionRoute permission="resellers.view"><AdminAgentSalesPage /></PermissionRoute>} />
                <Route path="devices" element={<PermissionRoute permission="network.view"><AdminDevicesPage /></PermissionRoute>} />
                <Route path="network-map" element={<PermissionRoute permission="network.view"><AdminNetworkMapPage /></PermissionRoute>} />
                <Route path="equipment" element={<PermissionRoute permission="equipment.view"><AdminEquipmentPage /></PermissionRoute>} />
                <Route path="payments" element={<PermissionRoute permission="payments.view"><AdminPaymentsPage /></PermissionRoute>} />
                <Route path="invoices" element={<PermissionRoute permission="finance.view"><AdminDocumentsPage /></PermissionRoute>} />
                <Route path="expenses" element={<PermissionRoute permission="finance.view"><AdminExpensesPage /></PermissionRoute>} />
                <Route path="tax" element={<AdminTaxPage />} />
                <Route path="billing" element={<PermissionRoute permission="billing.manage"><AdminBillingPage /></PermissionRoute>} />
                <Route path="billing/sms" element={<PermissionRoute permission={["billing.manage", "messages.wallet"]} any><AdminSmsCreditsPage /></PermissionRoute>} />
                <Route path="messages" element={<PermissionRoute permission="messages.view"><AdminMessagesPage /></PermissionRoute>} />
                <Route path="inbox" element={<PermissionRoute permission="inbox.view"><AdminInboxPage /></PermissionRoute>} />
                <Route path="inbox/:id" element={<PermissionRoute permission="inbox.view"><AdminInboxPage /></PermissionRoute>} />
                <Route path="assistant" element={<PermissionRoute permission="assistant.manage"><AdminAssistantPage /></PermissionRoute>} />
                <Route path="tickets" element={<PermissionRoute permission="tickets.view"><AdminSmartTicketsPage /></PermissionRoute>} />
                <Route path="campaigns" element={<PermissionRoute permission="campaigns.view"><AdminCampaignsPage /></PermissionRoute>} />
                <Route path="templates" element={<PermissionRoute permission={["templates.manage", "broadcasts.send"]} any><AdminTemplatesPage /></PermissionRoute>} />
                <Route path="feedback" element={<PermissionRoute permission="feedback.view"><AdminFeedbackPage /></PermissionRoute>} />
                <Route path="referrals" element={<PermissionRoute permission="referrals.view"><AdminReferralsPage /></PermissionRoute>} />
                <Route path="routers" element={<PermissionRoute permission="network.view"><AdminRoutersPage /></PermissionRoute>} />
                <Route path="incidents" element={<PermissionRoute permission={SEE_INCIDENTS} any><AdminIncidentsPage /></PermissionRoute>} />
                <Route path="incidents/:id" element={<PermissionRoute permission={SEE_INCIDENTS} any><AdminIncidentsPage /></PermissionRoute>} />
                <Route path="jobs" element={<PermissionRoute permission={SEE_JOBS} any><AdminJobsPage /></PermissionRoute>} />
                <Route path="jobs/:id" element={<PermissionRoute permission={SEE_JOBS} any><AdminJobsPage /></PermissionRoute>} />
                <Route path="compensation" element={<PermissionRoute permission={SEE_COMPENSATION} any><AdminCompensationPage /></PermissionRoute>} />
                <Route path="compensation/:id" element={<PermissionRoute permission={SEE_COMPENSATION} any><AdminCompensationPage /></PermissionRoute>} />
                <Route path="compliance" element={<PermissionRoute permission="compliance.export"><AdminCompliancePage /></PermissionRoute>} />
                <Route path="router-updates" element={<PermissionRoute permission="network.view"><AdminRouterUpdatesPage /></PermissionRoute>} />
                <Route path="router-updates/:id" element={<PermissionRoute permission="network.view"><AdminRouterUpdatesPage /></PermissionRoute>} />
                <Route path="vouchers" element={<PermissionRoute permission="vouchers.view"><AdminVouchersPage /></PermissionRoute>} />
                <Route path="broadcasts" element={<PermissionRoute permission="broadcasts.send"><AdminBroadcastsPage /></PermissionRoute>} />
                <Route path="analytics" element={<PermissionRoute permission="analytics.view"><AdminAnalyticsPage /></PermissionRoute>} />
                <Route path="analytics/team" element={<PermissionRoute permission="analytics.view"><AdminTeamPage /></PermissionRoute>} />
                <Route path="staff" element={<PermissionRoute permission="staff.view"><AdminStaffPage /></PermissionRoute>} />
                <Route path="roles" element={<PermissionRoute permission="roles.manage"><AdminRolesPage /></PermissionRoute>} />
                <Route path="audit" element={<PermissionRoute permission="audit.view"><AdminAuditPage /></PermissionRoute>} />
                <Route path="settings" element={<PermissionRoute any permission={SETTINGS_PARTS}><AdminSettingsPage /></PermissionRoute>} />
                <Route path="developers" element={<PermissionRoute permission="developers.manage"><AdminDevelopersPage /></PermissionRoute>} />
                <Route path="data" element={<PermissionRoute any permission={["settings.rules", "customers.edit", "plans.manage", "vouchers.manage", "campaigns.manage"]}><AdminDataPage /></PermissionRoute>} />
                <Route path="whats-new" element={<WhatsNewPage />} />
                <Route path="docs" element={<AdminDocsPage />} />
                <Route path="ip-addresses" element={<PermissionRoute permission="network.view"><AdminIpAddressesPage /></PermissionRoute>} />
                <Route path="feedback-to-netport" element={<AdminNetportFeedbackPage />} />
                <Route path="docs/:slug" element={<AdminDocsPage />} />
              </Route>

              {/* Policy drafts on a page of their own, so they print as they will look. */}
              <Route path="/platform/policies/refunds" element={<PlatformOwnerRoute><RefundsPage draft /></PlatformOwnerRoute>} />
              <Route path="/platform/policies/processing" element={<PlatformOwnerRoute><ProcessingPage draft /></PlatformOwnerRoute>} />

              {/* NetPort platform-owner console — lazy-loaded */}
              <Route
                path="/platform"
                element={
                  <PlatformOwnerRoute>
                    <Suspense fallback={<RouteFallback />}>
                      <PlatformLayout />
                    </Suspense>
                  </PlatformOwnerRoute>
                }
              >
                <Route index element={<PlatformOverviewPage />} />
                <Route path="business" element={<PlatformBusinessPage />} />
                <Route path="tenants" element={<PlatformTenantsPage />} />
                <Route path="tenants/:id" element={<PlatformTenantDetailPage />} />
                <Route path="billing" element={<PlatformBillingPage />} />
                <Route path="records" element={<PlatformRecordsPage />} />
                <Route path="receiving" element={<PlatformReceivingPage />} />
                <Route path="tax" element={<PlatformTaxPage />} />
                <Route path="messaging" element={<PlatformMessagingPage />} />
                <Route path="assistant" element={<PlatformAssistantPage />} />
                <Route path="plans" element={<PlatformPlansPage />} />
                <Route path="audit" element={<PlatformAuditPage />} />
                <Route path="team" element={<PlatformTeamPage />} />
                <Route path="feedback" element={<PlatformFeedbackPage />} />
                <Route path="security" element={<PlatformSecurityPage />} />
                <Route path="account" element={<AccountSecurityPage />} />
                <Route path="health" element={<PlatformHealthPage />} />
                <Route path="status" element={<PlatformStatusPage />} />
                <Route path="whats-new" element={<WhatsNewPage />} />
                <Route path="docs" element={<PlatformDocsPage />} />
                <Route path="docs/:slug" element={<PlatformDocsPage />} />
              </Route>

              <Route path="*" element={<NotFound />} />
              </Routes>
              </Suspense>
            </BrandingBoot>
          </SessionGate>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </ThemeProvider>
);

export default App;
