export interface ProviderPublicEnvVar {
  key: string;
  maskedValue: string;
  updatedAt: string;
}

export interface ProviderHubModelItem {
  id: string;
  label: string;
  visible: boolean;
}

export interface ProviderHubItem {
  id: string;
  name: string;
  signInVendor: string;
  category: "featured" | "more";
  authKinds: Array<"oauth" | "cli" | "api">;
  oauthKind?: "google" | "openrouter" | "github";
  hasOAuthAppConfig?: boolean;
  oauthClientIdPreview?: string;
  oauthProjectId?: string;
  protocol: "openai" | "anthropic";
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

export interface ProvidersSectionProps {
  onOpenCustomProvider: () => void;
  onModelsUpdated?: () => void;
}

export interface ProviderHubResponse {
  defaultProviderId: string;
  providers: ProviderHubItem[];
}

export interface InlineStatus {
  ok: boolean;
  message: string;
}

export interface RuntimeNote {
  message: string;
  updateAvailable?: boolean;
  latestVersion?: string | null;
}

export interface CopilotOAuthFlow {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
}

export interface BrowserOAuthWait {
  id: string;
  authUrl: string;
  prevConnected: boolean;
  prevLabel: string;
}

export interface CodexDesktopWait {
  prevMtimeMs?: number;
}
