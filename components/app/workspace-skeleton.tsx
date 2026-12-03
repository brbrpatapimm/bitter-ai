"use client";

import * as React from "react";
import { Separator } from "@/components/ui/separator";
import { Skeleton, SkeletonText } from "@/components/ui/skeleton";

const SIDEBAR_CHAT_WIDTHS = [
  ["74%", "58%", "66%"],
  ["62%", "48%"],
];

const INBOX_ROWS = [
  { title: "46%", ws: "64px", previewLast: "72%" },
  { title: "58%", ws: "78px", previewLast: "56%" },
  { title: "38%", ws: "56px", previewLast: "80%" },
  { title: "52%", ws: "70px", previewLast: "62%" },
];

export function SidebarSkeleton() {
  return (
    <aside
      role="status"
      aria-busy="true"
      aria-label="Loading sidebar"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground select-none"
    >
      <span className="sr-only">Loading sidebar</span>

      {/* Quick Search + Top Navigation */}
      <div className="space-y-2 p-3">
        <div className="flex h-8 w-full items-center justify-between rounded-lg border border-border bg-card/70 px-2.5">
          <div className="flex items-center gap-2">
            <Skeleton shape="circle" width={14} animation="shimmer" />
            <Skeleton shape="line" width={48} className="h-3" animation="shimmer" />
          </div>
          <Skeleton shape="rect" radius="sm" width={34} height={16} animation="shimmer" />
        </div>

        <div className="space-y-0.5">
          <div className="flex h-8 w-full items-center justify-between rounded-lg px-2.5">
            <div className="flex items-center gap-2">
              <Skeleton shape="circle" width={15} animation="shimmer" />
              <Skeleton shape="line" width={44} className="h-3" animation="shimmer" />
            </div>
            <Skeleton shape="line" width={14} className="h-2.5" animation="shimmer" />
          </div>
          <div className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5">
            <Skeleton shape="circle" width={15} animation="shimmer" />
            <Skeleton shape="line" width={108} className="h-3" animation="shimmer" />
          </div>
        </div>
      </div>

      <Separator />

      {/* Workspaces Header */}
      <div className="flex items-center justify-between px-3.5 pt-5 pb-2">
        <Skeleton shape="line" width={68} className="h-2.5" animation="shimmer" />
        <Skeleton shape="rect" radius="sm" width={20} height={20} animation="shimmer" />
      </div>

      {/* Workspace Tree */}
      <div className="min-h-0 flex-1 space-y-3 overflow-hidden px-3 pb-4">
        {SIDEBAR_CHAT_WIDTHS.map((group, gIdx) => (
          <div key={gIdx} className="space-y-1">
            <div className="flex h-8 items-center gap-2 px-2">
              <Skeleton shape="circle" width={12} animation="shimmer" />
              <Skeleton shape="rect" radius="sm" width={15} height={14} animation="shimmer" />
              <Skeleton
                shape="line"
                width={gIdx === 0 ? 72 : 54}
                className="h-3"
                animation="shimmer"
              />
            </div>
            <div className="space-y-1 pl-4">
              {group.map((w, rIdx) => (
                <div key={rIdx} className="flex h-8 items-center gap-2 rounded-lg px-2.5">
                  <Skeleton shape="circle" width={13} animation="shimmer" />
                  <Skeleton shape="line" width={w} className="h-3" animation="shimmer" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <Separator />

      {/* Footer Controls */}
      <div className="p-3">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <Skeleton shape="circle" width={28} animation="shimmer" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton shape="line" width={76} className="h-2.5" animation="shimmer" />
            <Skeleton shape="line" width={118} className="h-2" animation="shimmer" />
          </div>
          <Skeleton shape="rect" radius="sm" width={26} height={26} animation="shimmer" />
        </div>
      </div>
    </aside>
  );
}

export function InboxSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading workspace"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background select-none"
    >
      <span className="sr-only">Loading workspace</span>

      <div className="mx-auto w-full max-w-[680px] px-6 py-12">
        {/* Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Skeleton shape="line" width={64} className="h-6" animation="shimmer" />
            <div className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-card p-1">
              <Skeleton shape="rect" radius="sm" width={36} height={20} animation="shimmer" />
              <Skeleton shape="rect" radius="sm" width={48} height={20} animation="shimmer" />
            </div>
          </div>

          <Skeleton shape="rect" radius="sm" width={132} height={32} animation="shimmer" />
        </div>

        {/* Search Input */}
        <div className="mt-4 flex h-10 items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5">
          <div className="flex flex-1 items-center gap-2.5">
            <Skeleton shape="circle" width={16} animation="shimmer" />
            <Skeleton shape="line" width={180} className="h-3.5" animation="shimmer" />
          </div>
          <Skeleton shape="rect" radius="sm" width={38} height={18} animation="shimmer" />
        </div>

        {/* Conversation Feed Card */}
        <div className="mt-4 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {INBOX_ROWS.map((row, idx) => (
            <div key={idx} className="px-4 py-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <Skeleton shape="circle" width={7} animation="shimmer" />
                    <Skeleton
                      shape="line"
                      width={row.title}
                      className="h-3.5"
                      animation="shimmer"
                    />
                    <Skeleton shape="line" width={40} className="h-2.5" animation="shimmer" />
                  </div>
                  <Skeleton shape="line" width={row.ws} className="h-2.5" animation="shimmer" />
                </div>
                <Skeleton shape="line" width={28} className="h-3" animation="shimmer" />
              </div>

              <div className="mt-3 flex items-end justify-between gap-4">
                <SkeletonText
                  lines={2}
                  size="sm"
                  lastLineWidth={row.previewLast}
                  animation="shimmer"
                  className="max-w-[460px]"
                />
                <Skeleton
                  shape="rect"
                  radius="sm"
                  width={56}
                  height={24}
                  className="shrink-0"
                  animation="shimmer"
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
