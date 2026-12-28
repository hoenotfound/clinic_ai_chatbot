import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { api } from "./api";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { BusinessConfigProvider } from "./context/BusinessConfigContext";
import Layout from "./components/Layout";
import ScheduledInboxMessages from "./components/ScheduledInboxMessages";
import PortalRefreshMonitor from "./components/PortalRefreshMonitor";
import SettingsSectionLayout from "./components/SettingsSectionLayout";
import Login from "./pages/Login";
import { inboxLoginState } from "./utils/inboxDeepLink";
import Inbox from "./pages/Inbox";
import Contacts from "./pages/Contacts";
import Settings from "./pages/Settings";
import TeamAccess from "./pages/TeamAccess";
import ToolsRoute from "./pages/ToolsRoute";
import PromotionalBlast from "./pages/PromotionalBlast";
import Pipeline from "./pages/Pipeline";
import SalesFollowUp from "./pages/SalesFollowUp";
import Analytics from "./pages/Analytics";
import ConversationFlow from "./pages/ConversationFlow";
import SetupStatus from "./pages/SetupStatus";
import GoLive from "./pages/GoLive";
import ClientSetupWizard from "./pages/ClientSetupWizard";
import AdvancedConfig from "./pages/AdvancedConfig";
import Notifications from "./pages/Notifications";
import Appearance from "./pages/Appearance";
import {
  readClientSetupProgress,
  shouldAutoStartClientSetup,
} from "./utils/clientSetupWizard";

function homeForPermissions(permissions = {}, user = null) {
  if (permissions.view_all_leads || permissions.view_assigned_leads) return "/inbox";
  if (permissions.view_analytics) return "/analytics";
  if (permissions.manage_tools) return "/tools";
  if (permissions.manage_settings) return "/settings";
  if (permissions.manage_users) return "/settings/team";
  if (user?.role === "admin") return "/settings/setup";
  return "/no-access";
}

function ProtectedRoute({ children, anyCapabilities = [], adminOnly = false }) {
  const { user, username, permissions, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--color-bg)]">
        <p className="text-sm text-[var(--color-text-muted)]">Loading…</p>
      </div>
    );
  }

  if (!username) return <Navigate to="/login" replace state={inboxLoginState(location)} />;

  if (adminOnly && user?.role !== "admin") {
    return <Navigate to={homeForPermissions(permissions, user)} replace />;
  }

  if (anyCapabilities.length > 0 && !anyCapabilities.some((capability) => permissions[capability])) {
    return <Navigate to={homeForPermissions(permissions, user)} replace />;
  }

  return <Layout>{children}</Layout>;
}

function DefaultRoute() {
  const { user, username, permissions, loading } = useAuth();
  const adminDecisionKey = !loading && username && user?.role === "admin"
    ? `${username}:admin`
    : null;
  const [setupDecision, setSetupDecision] = useState({ key: null, target: null });

  useEffect(() => {
    let cancelled = false;
    if (!adminDecisionKey) return () => { cancelled = true; };

    api.getConfig()
      .then((config) => {
        if (cancelled) return;
        const progress = readClientSetupProgress(username, config.businessType);
        setSetupDecision({
          key: adminDecisionKey,
          target: shouldAutoStartClientSetup(config, progress)
            ? "/settings/client-setup"
            : null,
        });
      })
      .catch(() => {
        if (!cancelled) setSetupDecision({ key: adminDecisionKey, target: null });
      });

    return () => { cancelled = true; };
  }, [adminDecisionKey, username]);

  if (loading) return null;
  if (!username) return <Navigate to="/login" replace />;
  if (adminDecisionKey && setupDecision.key !== adminDecisionKey) return null;
  if (adminDecisionKey && setupDecision.key === adminDecisionKey && setupDecision.target) {
    return <Navigate to={setupDecision.target} replace />;
  }
  return <Navigate to={homeForPermissions(permissions, user)} replace />;
}

function NoAccess() {
  return (
    <div className="flex h-full items-center justify-center bg-[var(--color-bg)] px-4">
      <div className="w-full max-w-md rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-center shadow-sm sm:p-8">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--color-primary-light)] text-xl text-[var(--color-primary)]">🔒</div>
        <h1 className="mt-4 font-display text-xl font-bold">No portal access enabled</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-muted)]">
          Your account is active, but no portal capabilities are currently enabled. Ask an administrator to update your access.
        </p>
      </div>
    </div>
  );
}

function InboxPage() {
  return (
    <div className="relative h-full min-h-0">
      <Inbox />
      <ScheduledInboxMessages />
    </div>
  );
}

const LEAD_VIEW = ["view_assigned_leads", "view_all_leads"];

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <BusinessConfigProvider>
          <Routes>
            <Route path="/login" element={<Login />} />

            <Route path="/inbox" element={<ProtectedRoute anyCapabilities={LEAD_VIEW}><InboxPage /></ProtectedRoute>} />
            <Route path="/contacts" element={<ProtectedRoute anyCapabilities={LEAD_VIEW}><Contacts /></ProtectedRoute>} />
            <Route path="/pipeline" element={<ProtectedRoute anyCapabilities={LEAD_VIEW}><Pipeline /></ProtectedRoute>} />
            <Route path="/sales-follow-up" element={<ProtectedRoute anyCapabilities={LEAD_VIEW}><SalesFollowUp /></ProtectedRoute>} />
            <Route path="/analytics" element={<ProtectedRoute anyCapabilities={["view_analytics"]}><Analytics /></ProtectedRoute>} />
            <Route path="/tools" element={<ProtectedRoute anyCapabilities={["manage_tools"]}><ToolsRoute /></ProtectedRoute>} />
            <Route path="/promotional-blast" element={<ProtectedRoute adminOnly><PromotionalBlast /></ProtectedRoute>} />
            <Route path="/notifications" element={<Navigate to="/settings/notifications" replace />} />
            <Route
              path="/settings/notifications"
              element={(
                <ProtectedRoute>
                  <SettingsSectionLayout><Notifications /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route path="/settings/appearance" element={<ProtectedRoute><SettingsSectionLayout><Appearance /></SettingsSectionLayout></ProtectedRoute>} />
            <Route path="/tools/lead-distribution" element={<ProtectedRoute anyCapabilities={["manage_tools"]}><Navigate to="/tools?tool=lead-distribution" replace /></ProtectedRoute>} />
            <Route path="/conversation-flow" element={<ProtectedRoute anyCapabilities={["manage_settings"]}><ConversationFlow /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute anyCapabilities={["manage_settings"]}><Settings /></ProtectedRoute>} />
            <Route
              path="/settings/client-setup"
              element={(
                <ProtectedRoute adminOnly>
                  <SettingsSectionLayout><ClientSetupWizard /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route
              path="/settings/team"
              element={(
                <ProtectedRoute anyCapabilities={["manage_users"]}>
                  <SettingsSectionLayout><TeamAccess /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route
              path="/settings/go-live"
              element={(
                <ProtectedRoute adminOnly>
                  <SettingsSectionLayout><GoLive /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route
              path="/settings/setup"
              element={(
                <ProtectedRoute adminOnly>
                  <SettingsSectionLayout><SetupStatus /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route
              path="/settings/advanced-config"
              element={(
                <ProtectedRoute adminOnly>
                  <SettingsSectionLayout><AdvancedConfig /></SettingsSectionLayout>
                </ProtectedRoute>
              )}
            />
            <Route path="/setup" element={<Navigate to="/settings/setup" replace />} />
            <Route path="/no-access" element={<ProtectedRoute><NoAccess /></ProtectedRoute>} />

            <Route path="*" element={<DefaultRoute />} />
          </Routes>
          <PortalRefreshMonitor />
        </BusinessConfigProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
