"use client";

import * as React from "react";
import { toast } from "sonner";
import type { GatewayInfoPayload } from "@/components/app/gateways-section";

export function useGatewaySettings(open: boolean, onModelsUpdated?: () => void) {
  const [gatewayInfo, setGatewayInfo] = React.useState<GatewayInfoPayload | null>(null);
  const [showGatewayForm, setShowGatewayForm] = React.useState(false);
  const [customGatewayUrl, setCustomGatewayUrl] = React.useState("");
  const [customGatewayKey, setCustomGatewayKey] = React.useState("");
  const [savingGateway, setSavingGateway] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    fetch("/api/gateway", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setGatewayInfo(d);
        if (d.hasCustomOverride) {
          setCustomGatewayUrl(d.baseUrl || "");
        }
      })
      .catch(() => {});
  }, [open]);

  const handleSaveGatewayOverride = React.useCallback(async () => {
    const cleanUrl = customGatewayUrl.trim();
    if (!cleanUrl) {
      toast.error("Enter a Base URL");
      return;
    }
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_override",
          baseUrl: cleanUrl,
          apiKey: customGatewayKey.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to save gateway");
        return;
      }
      setGatewayInfo(data);
      setShowGatewayForm(false);
      onModelsUpdated?.();
      toast.success(
        data.connected
          ? `Connected · ${data.readyModelsCount} models`
          : "Gateway saved"
      );
    } finally {
      setSavingGateway(false);
    }
  }, [customGatewayKey, customGatewayUrl, onModelsUpdated]);

  const handleResetGateway = React.useCallback(async () => {
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset_override" }),
      });
      if (res.ok) {
        const data = await res.json();
        setGatewayInfo(data);
        setCustomGatewayUrl("");
        setCustomGatewayKey("");
        setShowGatewayForm(false);
        onModelsUpdated?.();
        toast.success("Reset to built-in gateway");
      }
    } finally {
      setSavingGateway(false);
    }
  }, [onModelsUpdated]);

  const handleTestGateway = React.useCallback(async () => {
    setSavingGateway(true);
    try {
      const res = await fetch("/api/gateway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_connection" }),
      });
      if (res.ok) {
        const data = await res.json();
        setGatewayInfo(data);
        onModelsUpdated?.();
        if (data.connected) {
          toast.success(`Online · ${data.readyModelsCount} models`);
        } else {
          toast.error("Gateway offline");
        }
      }
    } finally {
      setSavingGateway(false);
    }
  }, [onModelsUpdated]);

  return {
    gatewayInfo,
    setGatewayInfo,
    showGatewayForm,
    setShowGatewayForm,
    customGatewayUrl,
    setCustomGatewayUrl,
    customGatewayKey,
    setCustomGatewayKey,
    savingGateway,
    handleSaveGatewayOverride,
    handleResetGateway,
    handleTestGateway,
  };
}
