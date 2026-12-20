"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import {
  getPrimaryConnectLabel,
  getSignInDescription,
  getSignInTitleText,
} from "./provider-helpers";
import {
  BrowserOAuthWaitingBar,
  CliLoginWaitingBar,
  CopilotOAuthPanel,
  GoogleOAuthSetupPanel,
} from "./provider-signin-inline-panels";
import { ProviderSignInOverflowMenu } from "./provider-signin-overflow-menu";
import type {
  BrowserOAuthWait,
  CopilotOAuthFlow,
  ProviderHubItem,
} from "./types";

interface ProviderSignInCardProps {
  provider: ProviderHubItem;
  busyAction: string | null;
  isAgyConnecting: boolean;
  isCodexConnecting: boolean;
  oauthFlow: CopilotOAuthFlow | null;
  showGoogleOAuthSetup: boolean;
  googleRedirectUri: string;
  googleClientIdDraft: string;
  googleClientSecretDraft: string;
  googleProjectIdDraft: string;
  waitingForBrowserOAuth: BrowserOAuthWait | null;
  waitingForCliLogin: string | null;
  onCancelAgyLogin: () => void;
  onRestartAgyLogin: () => void;
  onCheckCodexNow: () => void;
  onOpenCodexDesktop: () => void;
  onCancelCodexWait: () => void;
  onPrimaryConnect: (provider: ProviderHubItem) => void;
  onRequestAgySwitch: () => void;
  onToggleGoogleOAuthSetup: () => void;
  onImportLocalAuth: (id: string) => void;
  onLaunchCliLogin: (id: string) => void;
  onRefreshStatus: () => void;
  onRequestDisconnect: (provider: ProviderHubItem) => void;
  onCancelOAuthFlow: () => void;
  onChangeGoogleClientId: (value: string) => void;
  onChangeGoogleClientSecret: (value: string) => void;
  onChangeGoogleProjectId: (value: string) => void;
  onCancelGoogleOAuthSetup: () => void;
  onSaveGoogleOAuthAndConnect: () => void;
  onCancelBrowserOAuthWait: () => void;
  onCancelCliLoginWait: () => void;
}

function SignInActions({
  provider,
  busyAction,
  isAgyConnecting,
  isCodexConnecting,
  hasOAuthFlow,
  onCancelAgyLogin,
  onRestartAgyLogin,
  onCheckCodexNow,
  onOpenCodexDesktop,
  onCancelCodexWait,
  onPrimaryConnect,
}: {
  provider: ProviderHubItem;
  busyAction: string | null;
  isAgyConnecting: boolean;
  isCodexConnecting: boolean;
  hasOAuthFlow: boolean;
  onCancelAgyLogin: () => void;
  onRestartAgyLogin: () => void;
  onCheckCodexNow: () => void;
  onOpenCodexDesktop: () => void;
  onCancelCodexWait: () => void;
  onPrimaryConnect: (provider: ProviderHubItem) => void;
}) {
  if (isAgyConnecting) {
    return (
      <>
        <Button
          type="button"
          variant="secondary"
          disabled={busyAction === "cancel_agy"}
          onClick={onCancelAgyLogin}
          className="text-xs"
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busyAction === "oauth"}
          onClick={onRestartAgyLogin}
          className="text-xs"
        >
          Restart
        </Button>
      </>
    );
  }

  if (isCodexConnecting) {
    return (
      <>
        <Button
          type="button"
          variant="secondary"
          disabled={busyAction === "import"}
          onClick={onCheckCodexNow}
          className="text-xs"
        >
          Check now
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={onOpenCodexDesktop}
          className="text-xs"
        >
          Open Codex
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={onCancelCodexWait}
          className="text-xs"
        >
          Cancel
        </Button>
      </>
    );
  }

  if (hasOAuthFlow) return null;

  const isSignInBusy =
    busyAction === "oauth" ||
    busyAction === "cli_login" ||
    busyAction === "install" ||
    busyAction === "import";

  return (
    <button
      type="button"
      disabled={isSignInBusy}
      onClick={() => onPrimaryConnect(provider)}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-action-accent px-4 text-sm font-medium text-white transition-colors hover:bg-action-accent-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-45"
    >
      {isSignInBusy && <Loader2 className="size-4 animate-spin" />}
      <span>{getPrimaryConnectLabel(provider)}</span>
    </button>
  );
}

export function ProviderSignInCard(props: ProviderSignInCardProps) {
  const {
    provider,
    busyAction,
    isAgyConnecting,
    isCodexConnecting,
    oauthFlow,
    showGoogleOAuthSetup,
    waitingForBrowserOAuth,
    waitingForCliLogin,
  } = props;

  const isConnecting = isAgyConnecting || isCodexConnecting;
  const heading =
    provider.connected && (provider.agyInstalled || provider.codexDesktopInstalled)
      ? "Accounts"
      : "Sign-in";
  const description = getSignInDescription(provider, {
    isAgyConnecting,
    isCodexConnecting,
  });

  return (
    <section className="space-y-2.5">
      <CardSectionHeading>{heading}</CardSectionHeading>
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle className="flex items-center gap-2">
              {isConnecting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin text-action-accent" />
                  <span>
                    {isCodexConnecting ? "Waiting for Codex Desktop" : "Connecting"}
                  </span>
                </>
              ) : (
                <span>{getSignInTitleText(provider)}</span>
              )}
            </CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <SignInActions
              provider={provider}
              busyAction={busyAction}
              isAgyConnecting={isAgyConnecting}
              isCodexConnecting={isCodexConnecting}
              hasOAuthFlow={Boolean(oauthFlow)}
              onCancelAgyLogin={props.onCancelAgyLogin}
              onRestartAgyLogin={props.onRestartAgyLogin}
              onCheckCodexNow={props.onCheckCodexNow}
              onOpenCodexDesktop={props.onOpenCodexDesktop}
              onCancelCodexWait={props.onCancelCodexWait}
              onPrimaryConnect={props.onPrimaryConnect}
            />

            {!isConnecting && (
              <ProviderSignInOverflowMenu
                provider={provider}
                busyAction={busyAction}
                onRequestAgySwitch={props.onRequestAgySwitch}
                onToggleGoogleOAuthSetup={props.onToggleGoogleOAuthSetup}
                onOpenCodexDesktop={props.onOpenCodexDesktop}
                onImportLocalAuth={props.onImportLocalAuth}
                onLaunchCliLogin={props.onLaunchCliLogin}
                onRefreshStatus={props.onRefreshStatus}
                onRequestDisconnect={props.onRequestDisconnect}
              />
            )}
          </div>
        </CardRow>

        {oauthFlow && (
          <CopilotOAuthPanel
            oauthFlow={oauthFlow}
            onCancel={props.onCancelOAuthFlow}
          />
        )}

        {provider.oauthKind === "google" && showGoogleOAuthSetup && (
          <GoogleOAuthSetupPanel
            provider={provider}
            busyAction={busyAction}
            googleRedirectUri={props.googleRedirectUri}
            googleClientIdDraft={props.googleClientIdDraft}
            googleClientSecretDraft={props.googleClientSecretDraft}
            googleProjectIdDraft={props.googleProjectIdDraft}
            onChangeClientId={props.onChangeGoogleClientId}
            onChangeClientSecret={props.onChangeGoogleClientSecret}
            onChangeProjectId={props.onChangeGoogleProjectId}
            onCancel={props.onCancelGoogleOAuthSetup}
            onSaveAndConnect={props.onSaveGoogleOAuthAndConnect}
          />
        )}

        {waitingForBrowserOAuth?.id === provider.id && !oauthFlow && (
          <BrowserOAuthWaitingBar
            signInVendor={provider.signInVendor}
            wait={waitingForBrowserOAuth}
            onCancel={props.onCancelBrowserOAuthWait}
          />
        )}

        {waitingForCliLogin === provider.id && !oauthFlow && (
          <CliLoginWaitingBar
            signInVendor={provider.signInVendor}
            busyAction={busyAction}
            onCheckNow={() => props.onImportLocalAuth(provider.id)}
            onCancel={props.onCancelCliLoginWait}
          />
        )}
      </Card>
    </section>
  );
}
