"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface ProviderLogoProps {
  id: string;
  size?: "sm" | "md" | "lg";
  framed?: boolean;
  className?: string;
}

const SIZE_MAP = {
  sm: { box: "size-6 rounded-md", svg: "size-4" },
  md: { box: "size-8 rounded-lg", svg: "size-5" },
  lg: { box: "size-11 rounded-xl", svg: "size-6" },
} as const;

function ProviderSvgMark({ id, className }: { id: string; className?: string }) {
  const key = id.toLowerCase();

  switch (key) {
    case "opencode":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect
            x="4.5"
            y="3"
            width="15"
            height="18"
            rx="1.5"
            stroke="currentColor"
            strokeWidth="2.4"
          />
          <rect x="8.5" y="9" width="7" height="7.5" fill="currentColor" opacity="0.32" />
        </svg>
      );

    case "chatgpt":
    case "openai":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z" />
        </svg>
      );

    case "claude":
    case "anthropic":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <g stroke="#D97757" strokeWidth="2.1" strokeLinecap="round">
            <line x1="12" y1="3" x2="12" y2="9" />
            <line x1="12" y1="15" x2="12" y2="21" />
            <line x1="3" y1="12" x2="9" y2="12" />
            <line x1="15" y1="12" x2="21" y2="12" />
            <line x1="5.6" y1="5.6" x2="9.6" y2="9.6" />
            <line x1="14.4" y1="14.4" x2="18.4" y2="18.4" />
            <line x1="18.4" y1="5.6" x2="14.4" y2="9.6" />
            <line x1="9.6" y1="14.4" x2="5.6" y2="18.4" />
          </g>
          <circle cx="12" cy="12" r="2.2" fill="#D97757" />
        </svg>
      );

    case "grok":
    case "xai":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M18.6 5.4A8.5 8.5 0 1 0 19.7 15.2"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M5 19L19.5 4.5"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      );

    case "gemini":
    case "google":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="bitter-gemini-grad" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#9B72CB" />
              <stop offset="55%" stopColor="#818CF8" />
              <stop offset="100%" stopColor="#4285F4" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.5C12.55 7.45 16.55 11.45 21.5 12C16.55 12.55 12.55 16.55 12 21.5C11.45 16.55 7.45 12.55 2.5 12C7.45 11.45 11.45 7.45 12 2.5Z"
            fill="url(#bitter-gemini-grad)"
          />
        </svg>
      );

    case "copilot":
    case "github":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 3C7.9 3 5.2 5.1 4.6 8.3c-.9.3-1.6 1.2-1.6 2.2v3c0 1 .7 1.9 1.7 2.2C5.9 18.8 8.7 20.5 12 20.5s6.1-1.7 7.3-4.8c1-.3 1.7-1.2 1.7-2.2v-3c0-1-.7-1.9-1.6-2.2C18.8 5.1 16.1 3 12 3zm-3.2 4.3c1.6 0 2.5 1.1 2.7 2.7-.2 1.8-1.1 3-2.9 3s-2.9-1.2-2.9-2.8c0-1.7 1.3-2.9 3.1-2.9zm6.4 0c1.8 0 3.1 1.2 3.1 2.9 0 1.6-1.1 2.8-2.9 2.8s-2.7-1.2-2.9-3c.2-1.6 1.1-2.7 2.7-2.7zM9 14.5c.7 0 1.2.6 1.2 1.4 0 .8-.5 1.4-1.2 1.4s-1.2-.6-1.2-1.4c0-.8.5-1.4 1.2-1.4zm6 0c.7 0 1.2.6 1.2 1.4 0 .8-.5 1.4-1.2 1.4s-1.2-.6-1.2-1.4c0-.8.5-1.4 1.2-1.4z" />
        </svg>
      );

    case "cursor":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z" fill="currentColor" opacity="0.22" />
          <path d="M12 2.5L20.5 7.4L12 12.2L3.5 7.4L12 2.5Z" fill="currentColor" />
          <path d="M12 12.2L20.5 7.4V16.6L12 21.5V12.2Z" fill="currentColor" opacity="0.65" />
          <path d="M12 12.2L3.5 7.4V16.6L12 21.5V12.2Z" fill="currentColor" opacity="0.38" />
        </svg>
      );

    case "cline":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <rect x="10.8" y="2.5" width="2.4" height="3" rx="1" />
          <rect x="4" y="6" width="16" height="13.5" rx="4.5" />
          <circle cx="9.3" cy="12.5" r="1.65" fill="var(--card)" />
          <circle cx="14.7" cy="12.5" r="1.65" fill="var(--card)" />
        </svg>
      );

    case "pi":
    case "muse":
    case "inception":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M5.5 7.5L10.5 12L5.5 16.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line
            x1="12.5"
            y1="16.5"
            x2="18.5"
            y2="16.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );

    case "deepseek":
      return (
        <svg viewBox="0 0 24 24" fill="#4D6BFE" className={className} aria-hidden="true">
          <path d="M19.8 9.2c-.8-1.4-2.1-2-3.4-1.7.4-.9.4-1.9-.1-2.5-.6-.7-1.8-.3-2.5.6-.7.9-1.1 2-1.4 2.8-2.3-.8-5.1-.4-7.1 1.4C3.5 11.4 2.8 14 3.5 16.4c.8 2.6 3.5 4.2 6.8 4.2 4.3 0 8.2-2.7 9.7-6.7.6-1.6.5-3.4-.2-4.7zm-9.4 4.7a1.15 1.15 0 1 1 0-2.3 1.15 1.15 0 0 1 0 2.3z" />
        </svg>
      );

    case "openrouter":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M4 12H9.5L13.5 7H19M9.5 12L13.5 17H19"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M16.5 4.8L19.2 7L16.5 9.2M16.5 14.8L19.2 17L16.5 19.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "hermes":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 3.5c-3.9 0-7 3.1-7 7v4.5l2.5 2.5v2h9v-2l2.5-2.5v-4.5c0-3.9-3.1-7-7-7zm-3.2 8.2c0-1.8 1.4-3.2 3.2-3.2s3.2 1.4 3.2 3.2v2.3H8.8v-2.3z" />
        </svg>
      );

    case "kimi":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M6.5 5.5V18.5M6.5 12L15 5.5M9.8 10.2L16 18.5"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.8" cy="6.2" r="1.8" fill="#60A5FA" />
        </svg>
      );

    case "devin":
      return (
        <svg viewBox="0 0 24 24" fill="#38BDF8" className={className} aria-hidden="true">
          <circle cx="12" cy="6.5" r="2.6" />
          <circle cx="7" cy="15.5" r="2.6" />
          <circle cx="17" cy="15.5" r="2.6" />
          <path
            d="M12 9.1L8.5 13.4M12 9.1L15.5 13.4M9.6 15.5H14.4"
            stroke="#38BDF8"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );

    case "mistral":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="4.5" width="3.6" height="3.2" fill="#FFD800" />
          <rect x="17.4" y="4.5" width="3.6" height="3.2" fill="#FFD800" />
          <rect x="3" y="7.7" width="7.2" height="3.2" fill="#FFAF00" />
          <rect x="13.8" y="7.7" width="7.2" height="3.2" fill="#FFAF00" />
          <rect x="3" y="10.9" width="18" height="3.2" fill="#FF8205" />
          <rect x="3" y="14.1" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="10.2" y="14.1" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="17.4" y="14.1" width="3.6" height="3.2" fill="#FA500F" />
          <rect x="3" y="17.3" width="3.6" height="2.4" fill="#E10500" />
          <rect x="17.4" y="17.3" width="3.6" height="2.4" fill="#E10500" />
        </svg>
      );

    case "groq":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M18.2 9.5A6.7 6.7 0 1 0 18.7 12.8H12.5"
            stroke="#F55036"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="12.5" cy="12.8" r="1.4" fill="#F55036" />
        </svg>
      );

    case "nvidia":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M3.5 12C6 7.8 9.2 6 12.8 6c4.2 0 7.2 3 7.7 6-.5 3-3.5 6-7.7 6-3.6 0-6.8-1.8-9.3-6Z"
            stroke="#76B900"
            strokeWidth="2.1"
            strokeLinejoin="round"
          />
          <circle cx="12.5" cy="12" r="2.7" fill="#76B900" />
        </svg>
      );

    case "zai":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M5.5 6.5H18.5L5.5 17.5H18.5"
            stroke="#60A5FA"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "mimo":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="5.5" fill="#FF6900" />
          <path
            d="M7.5 16V9.2C7.5 8.8 7.8 8.5 8.2 8.5H12.3C13.3 8.5 14 9.2 14 10.2V16M10.8 11.2V16M16.5 8.5V16"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      );

    case "minimax":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M4.5 16.5V8.5L9.5 13.5L14.5 8.5L19.5 13.5V16.5"
            stroke="#F43F5E"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "perplexity":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M12 3V21M5 7L12 12L19 7M5 17L12 12L19 17M7 4.5V11M17 4.5V11M7 13V19.5M17 13V19.5"
            stroke="#20B8CD"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "together":
      return (
        <svg viewBox="0 0 24 24" fill="#60A5FA" className={className} aria-hidden="true">
          <circle cx="12" cy="5.5" r="2.1" />
          <circle cx="17.5" cy="8.8" r="2.1" />
          <circle cx="17.5" cy="15.2" r="2.1" />
          <circle cx="12" cy="18.5" r="2.1" />
          <circle cx="6.5" cy="15.2" r="2.1" />
          <circle cx="6.5" cy="8.8" r="2.1" />
        </svg>
      );

    case "fireworks":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <g stroke="#FB923C" strokeWidth="2.2" strokeLinecap="round">
            <line x1="12" y1="3.5" x2="12" y2="8.5" />
            <line x1="12" y1="15.5" x2="12" y2="20.5" />
            <line x1="3.5" y1="12" x2="8.5" y2="12" />
            <line x1="15.5" y1="12" x2="20.5" y2="12" />
            <line x1="6" y1="6" x2="9.3" y2="9.3" />
            <line x1="14.7" y1="14.7" x2="18" y2="18" />
            <line x1="18" y1="6" x2="14.7" y2="9.3" />
            <line x1="9.3" y1="14.7" x2="6" y2="18" />
          </g>
        </svg>
      );

    case "sakelar":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="7" width="18" height="10" rx="5" stroke="currentColor" strokeWidth="2" />
          <circle cx="16" cy="12" r="2.8" fill="currentColor" />
        </svg>
      );

    case "siliconflow":
    case "deepinfra":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M12 3.5L20 8L12 12.5L4 8L12 3.5Z" stroke="#818CF8" strokeWidth="2" strokeLinejoin="round" />
          <path d="M4 12.5L12 17L20 12.5M4 16.5L12 21L20 16.5" stroke="#818CF8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "chutes":
    case "nebius":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M4.5 13A7.5 7.5 0 0 1 19.5 13H4.5Z" stroke="#38BDF8" strokeWidth="2" strokeLinejoin="round" />
          <path d="M7 13L12 19.5L17 13M12 13V19.5" stroke="#38BDF8" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "sambanova":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M16.5 7.5C15.5 5.8 13.8 5 12 5C9.2 5 7 6.8 7 9.2C7 11.4 9.1 12.3 12 12.8C14.9 13.3 17 14.3 17 16.5C17 18.8 14.8 20 12 20C9.8 20 8 19 7 17.3" stroke="#FACC15" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );

    case "hyperbolic":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M6 5V19M18 5V19M6 12C9 10.2 15 13.8 18 12" stroke="#C084FC" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );

    case "venice":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M5 6L12 19L19 6" stroke="#F43F5E" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "featherless":
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M19.5 4.5C13 4.8 8.2 9.2 6.5 15.5L4.5 19.5L8.5 17.5C14.8 15.8 19.2 11 19.5 4.5Z" stroke="#A78BFA" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="9" cy="7" r="2" fill="var(--card)" stroke="currentColor" strokeWidth="2" />
          <line x1="4" y1="12" x2="20" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="15" cy="12" r="2" fill="var(--card)" stroke="currentColor" strokeWidth="2" />
          <line x1="4" y1="17" x2="20" y2="17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="10" cy="17" r="2" fill="var(--card)" stroke="currentColor" strokeWidth="2" />
        </svg>
      );
  }
}

export function ProviderLogo({
  id,
  size = "md",
  framed = false,
  className,
}: ProviderLogoProps) {
  const dims = SIZE_MAP[size];
  if (!framed) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center text-foreground",
          size === "sm" ? "size-5" : size === "lg" ? "size-10" : "size-6",
          className
        )}
      >
        <ProviderSvgMark id={id} className={dims.svg} />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-border bg-secondary/75 text-foreground",
        dims.box,
        className
      )}
    >
      <ProviderSvgMark id={id} className={dims.svg} />
    </span>
  );
}
