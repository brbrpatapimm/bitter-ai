"use client";

import * as React from "react";
import { motion } from "motion/react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardRow, CardSectionHeading, CardTitle } from "@/components/ui/card";
import { springs } from "@/lib/motion";

interface AccountTabProps {
  profileName?: string | null;
  onLogout: () => void;
}

export function AccountTab({ profileName, onLogout }: AccountTabProps) {
  return (
    <motion.div
      key="account"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-3"
    >
      <CardSectionHeading>Profile</CardSectionHeading>

      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="space-y-0.5">
            <CardDescription>Active profile</CardDescription>
            <CardTitle className="text-sm">{profileName || "Bitter AI User"}</CardTitle>
          </div>
          <Button type="button" variant="outline" onClick={onLogout} className="text-xs">
            <LogOut className="size-4" />
            <span>Sign out</span>
          </Button>
        </CardRow>
      </Card>
    </motion.div>
  );
}
