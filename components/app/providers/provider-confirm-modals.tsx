"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ProviderHubItem } from "./types";

interface ProviderConfirmModalsProps {
  confirmDisconnectProvider: ProviderHubItem | null;
  confirmAgySwitch: boolean;
  busyAction: string | null;
  onCloseDisconnect: () => void;
  onConfirmDisconnect: (id: string) => void;
  onCloseAgySwitch: () => void;
  onUseApiKeyInstead: () => void;
  onConfirmAgySwitch: () => void;
}

export function ProviderConfirmModals({
  confirmDisconnectProvider,
  confirmAgySwitch,
  busyAction,
  onCloseDisconnect,
  onConfirmDisconnect,
  onCloseAgySwitch,
  onUseApiKeyInstead,
  onConfirmAgySwitch,
}: ProviderConfirmModalsProps) {
  return (
    <>
      <Dialog
        open={Boolean(confirmDisconnectProvider)}
        onOpenChange={(open) => {
          if (!open) onCloseDisconnect();
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Disconnect{" "}
              {confirmDisconnectProvider?.accountLabel ||
                confirmDisconnectProvider?.name}
              ?
            </DialogTitle>
            <DialogDescription>
              {confirmDisconnectProvider?.agyInstalled
                ? "This disconnects Gemini inside Bitter AI and removes its models from the picker. Your Antigravity app and terminal CLI keep their own sign-in."
                : `This signs ${confirmDisconnectProvider?.name || "this provider"} out of Bitter AI and removes its models from the model picker.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busyAction === "disconnect"}
              onClick={onCloseDisconnect}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busyAction === "disconnect" || !confirmDisconnectProvider}
              onClick={() => {
                if (confirmDisconnectProvider) {
                  onConfirmDisconnect(confirmDisconnectProvider.id);
                }
              }}
            >
              {busyAction === "disconnect" && (
                <Loader2 className="size-4 animate-spin" />
              )}
              <span>
                {busyAction === "disconnect" ? "Disconnecting..." : "Disconnect"}
              </span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={confirmAgySwitch}
        onOpenChange={(open) => {
          if (!open) onCloseAgySwitch();
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Switch Google Antigravity account?</DialogTitle>
            <DialogDescription>
              Google Antigravity CLI shares a single login session on Windows.
              Signing in with a different Google account here will also switch
              the active account in your main Google Antigravity app. To use a
              separate Google account only inside Bitter AI, connect via a
              Gemini API Key instead.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" onClick={onCloseAgySwitch}>
              Cancel
            </Button>
            <Button type="button" variant="secondary" onClick={onUseApiKeyInstead}>
              Use API Key instead
            </Button>
            <Button
              type="button"
              disabled={busyAction === "oauth"}
              onClick={onConfirmAgySwitch}
            >
              Switch account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
