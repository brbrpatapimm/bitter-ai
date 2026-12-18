import type { ChildProcess } from "node:child_process";
import type {
  BuiltinCloudProviderId,
  CustomProviderProtocol,
} from "@/lib/cloud-providers";

export type ProviderAuthKind = "oauth" | "cli" | "api";
export type ProviderOAuthKind = "google" | "openrouter" | "github";

export interface ProviderHubCatalogEntry {
  id: string;
  name: string;
  category: "featured" | "more";
  authKinds: ProviderAuthKind[];
  oauthKind?: ProviderOAuthKind;
  protocol: CustomProviderProtocol;
  baseUrl?: string;
  builtinCloudId?: BuiltinCloudProviderId;
  cliBinaries?: string[];
  windowsAppPaths?: string[];
  npmPackage?: string;
  signInVendor?: string;
  installCommand?: string;
  loginCommand?: string;
  docsUrl: string;
  defaultStatusWhenMissing: "Not downloaded" | "Not installed" | "Not connected";
  curatedModels: string[];
  accentColor: string;
  monogram: string;
}

export interface StoredProviderEnvVar {
  key: string;
  value: string;
  updatedAt: string;
}

export interface StoredProviderOAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  accountLabel?: string;
  updatedAt: string;
}

export interface StoredGoogleOAuthApp {
  clientId: string;
  clientSecret: string;
  projectId?: string;
}

export interface StoredProvidersHubFile {
  defaultProviderId: string;
  oauthTokens: Record<string, StoredProviderOAuthToken>;
  googleOAuthApp?: StoredGoogleOAuthApp;
  disabledProviders: Record<string, boolean>;
  disconnectedLocalSessions: Record<string, boolean>;
  hiddenModels: Record<string, string[]>;
  envVars: Record<string, StoredProviderEnvVar[]>;
}

export interface ProviderHubModelItem {
  id: string;
  label: string;
  visible: boolean;
}

export interface AgyModelEntry {
  id: string;
  label: string;
}

export interface AgyLoginRuntimeState {
  active: boolean;
  status: "idle" | "connecting" | "connected" | "error";
  error?: string;
  startedAt?: number;
  child?: ChildProcess | null;
}

export interface PendingPkceSession {
  provider: "google" | "openrouter";
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

export interface ProviderPublicEnvVar {
  key: string;
  maskedValue: string;
  updatedAt: string;
}

export interface ProviderHubPublicItem {
  id: string;
  name: string;
  signInVendor: string;
  category: "featured" | "more";
  authKinds: ProviderAuthKind[];
  oauthKind?: ProviderOAuthKind;
  hasOAuthAppConfig?: boolean;
  oauthClientIdPreview?: string;
  oauthProjectId?: string;
  protocol: CustomProviderProtocol;
  baseUrl: string;
  docsUrl: string;
  accentColor: string;
  monogram: string;
  connected: boolean;
  enabled: boolean;
  availableLocally: boolean;
  hasLocalSession: boolean;
  agyInstalled?: boolean;
  agyLoginActive?: boolean;
  codexDesktopInstalled?: boolean;
  installedVersion: string | null;
  npmPackage?: string;
  statusLabel: string;
  keyPreview: string;
  accountLabel?: string;
  modelsCount: number;
  models?: ProviderHubModelItem[];
  usedByAgentsCount: number;
  canInstallCli: boolean;
  canLaunchCliLogin: boolean;
  canImportLocalAuth: boolean;
  installCommand?: string;
  loginCommand?: string;
  envVars: ProviderPublicEnvVar[];
  isDefault: boolean;
}

export interface ProvidersHubStatusPayload {
  defaultProviderId: string;
  providers: ProviderHubPublicItem[];
}
