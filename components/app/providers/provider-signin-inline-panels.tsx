"use client";

import * as React from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardDescription, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  BrowserOAuthWait,
  CopilotOAuthFlow,
  ProviderHubItem,
} from "./types";

interface CopilotOAuthPanelProps {
  oauthFlow: CopilotOAuthFlow;
  onCancel: () => void;
}

export function CopilotOAuthPanel({ oauthFlow, onCancel }: CopilotOAuthPanelProps) {
  return (
    <div className="space-y-3 border-t border-border px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <code className="rounded-lg border border-input bg-secondary px-3 py-1.5 font-mono text-sm font-semibold tracking-widest text-foreground">
            {oauthFlow.userCode}
          </code>
          <CopyButton
            value={oauthFlow.userCode}
            variant="outline"
            size="sm"
            copyLabel="Copy code"
            copiedLabel="Copied"
            successTone="neutral"
            className="min-h-11 px-3 text-xs"
          >
            Copy
          </CopyButton>
        </div>
        <a
          href={oauthFlow.verificationUri}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-action-accent px-4 text-xs font-medium text-white transition-colors hover:bg-action-accent-hover"
        >
          <span>Open GitHub</span>
          <ExternalLink className="size-3.5" />
        </a>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <Loader2 className="size-3.5 animate-spin" />
          <span>Waiting for authorization...</span>
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-11 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

interface GoogleOAuthSetupPanelProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  googleRedirectUri: string;
  googleClientIdDraft: string;
  googleClientSecretDraft: string;
  googleProjectIdDraft: string;
  onChangeClientId: (value: string) => void;
  onChangeClientSecret: (value: string) => void;
  onChangeProjectId: (value: string) => void;
  onCancel: () => void;
  onSaveAndConnect: () => void;
}

export function GoogleOAuthSetupPanel({
  provider,
  busyAction,
  googleRedirectUri,
  googleClientIdDraft,
  googleClientSecretDraft,
  googleProjectIdDraft,
  onChangeClientId,
  onChangeClientSecret,
  onChangeProjectId,
  onCancel,
  onSaveAndConnect,
}: GoogleOAuthSetupPanelProps) {
  return (
    <div className="space-y-3 border-t border-border px-4 py-3.5">
      <div className="space-y-1">
        <CardTitle className="text-xs">Google Cloud OAuth App</CardTitle>
        <CardDescription>
          Enter your Google Cloud OAuth credentials to sign in with Google in the
          browser, or use an API key below.
        </CardDescription>
      </div>

      {googleRedirectUri && (
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">
            Authorized Redirect URI
          </Label>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-3 py-2.5 font-mono text-xs text-foreground">
              {googleRedirectUri}
            </code>
            <CopyButton
              value={googleRedirectUri}
              variant="outline"
              size="sm"
              copyLabel="Copy URI"
              copiedLabel="Copied"
              successTone="neutral"
              className="min-h-11 shrink-0 px-3 text-xs"
            >
              Copy
            </CopyButton>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="google-oauth-client-id" className="text-xs text-muted-foreground">
            Client ID
          </Label>
          <Input
            id="google-oauth-client-id"
            value={googleClientIdDraft}
            onChange={(e) => onChangeClientId(e.target.value)}
            placeholder={provider.oauthClientIdPreview || "xxxx.apps.googleusercontent.com"}
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="google-oauth-secret" className="text-xs text-muted-foreground">
            Client Secret
          </Label>
          <Input
            id="google-oauth-secret"
            type="password"
            value={googleClientSecretDraft}
            onChange={(e) => onChangeClientSecret(e.target.value)}
            placeholder="GOCSPX-..."
            className="font-mono text-xs"
          />
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="google-oauth-project" className="text-xs text-muted-foreground">
          GCP Project ID (optional)
        </Label>
        <Input
          id="google-oauth-project"
          value={googleProjectIdDraft}
          onChange={(e) => onChangeProjectId(e.target.value)}
          placeholder="my-gcp-project"
          className="font-mono text-xs"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <a
          href="https://console.cloud.google.com/apis/credentials"
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          <span>Google Cloud Console</span>
          <ExternalLink className="size-3.5" />
        </a>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} className="text-xs">
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busyAction === "oauth" || !googleClientIdDraft.trim()}
            onClick={onSaveAndConnect}
            className="bg-action-accent text-xs text-white hover:bg-action-accent-hover"
          >
            {busyAction === "oauth" && <Loader2 className="size-3.5 animate-spin" />}
            <span>Save &amp; Sign in</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

interface BrowserOAuthWaitingBarProps {
  signInVendor: string;
  wait: BrowserOAuthWait;
  onCancel: () => void;
}

export function BrowserOAuthWaitingBar({
  signInVendor,
  wait,
  onCancel,
}: BrowserOAuthWaitingBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-2 text-foreground">
        <Loader2 className="size-3.5 animate-spin text-action-accent" />
        <span>Waiting for {signInVendor} sign-in in browser...</span>
      </span>
      <div className="flex items-center gap-2">
        <a
          href={wait.authUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-input bg-secondary px-3 text-xs font-medium text-foreground hover:border-control-border-hover"
        >
          <span>Reopen</span>
          <ExternalLink className="size-3" />
        </a>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-9 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

interface CliLoginWaitingBarProps {
  signInVendor: string;
  busyAction: string | null;
  onCheckNow: () => void;
  onCancel: () => void;
}

export function CliLoginWaitingBar({
  signInVendor,
  busyAction,
  onCheckNow,
  onCancel,
}: CliLoginWaitingBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-2 text-foreground">
        <Loader2 className="size-3.5 animate-spin text-action-accent" />
        <span>Waiting for {signInVendor} sign-in...</span>
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busyAction === "import"}
          onClick={onCheckNow}
          className="text-xs"
        >
          Check now
        </Button>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-9 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
