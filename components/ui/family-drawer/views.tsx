"use client";

import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import {
  BannedIcon,
  DangerIcon,
  FaceIDIcon,
  LockIcon,
  PassIcon,
  PhraseIcon,
  RecoveryPhraseIcon,
  ShieldIcon,
  WarningIcon,
} from "@/components/ui/family-drawer/icons";

export type SetView = (view: string) => void;

export type FamilyDrawerApi = {
  view: string;
  setView: SetView;
  close: () => void;
};

export type FamilyDrawerView = ReactNode | ((api: FamilyDrawerApi) => ReactNode);

export const DEFAULT_ACCENT = "#4DAFFF";
export const DEFAULT_DANGER = "#FF3F40";

export function Button({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      data-vaul-no-drag=""
      className="focus-visible:shadow-focus-ring-button flex h-12 w-full items-center gap-[15px] rounded-xl bg-secondary px-4 text-[17px] font-semibold text-foreground transition-transform focus:scale-95 active:scale-95 md:font-medium"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  onClick,
  className,
  style,
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      data-vaul-no-drag=""
      style={style}
      className={clsx(
        "focus-visible:shadow-focus-ring-button flex h-12 w-full items-center justify-center gap-[15px] rounded-full text-center text-[19px] font-semibold transition-transform focus:scale-95 active:scale-95 md:font-medium",
        className
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function Header({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: ReactNode;
  description: ReactNode;
}) {
  return (
    <header className="mt-[21px]">
      {icon}
      <h2 className="mt-2.5 text-[22px] font-semibold text-foreground md:font-medium">
        {title}
      </h2>
      <p className="mt-3 max-w-[65ch] text-[17px] leading-[24px] font-medium text-muted-foreground md:font-normal">
        {description}
      </p>
    </header>
  );
}

export function Phrase({ setView, accent = DEFAULT_ACCENT }: { setView: SetView; accent?: string }) {
  return (
    <div>
      <div className="px-2">
        <Header
          icon={<RecoveryPhraseIcon />}
          title="Secret Recovery Phrase"
          description="Your Secret Recovery Phrase is the key used to back up your wallet. Keep it secret at all times."
        />
        <ul className="mt-6 space-y-4 border-t border-border pt-6">
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <ShieldIcon />
            Keep your Secret Phrase safe
          </li>
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <PassIcon />
            Don’t share it with anyone else
          </li>
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <BannedIcon />
            If you lose it, we can’t recover it
          </li>
        </ul>
      </div>
      <div className="mt-7 flex gap-4">
        <SecondaryButton onClick={() => setView("default")} className="bg-secondary text-foreground">
          Cancel
        </SecondaryButton>
        <SecondaryButton
          onClick={() => setView("default")}
          className="text-primary-foreground"
          style={{ backgroundColor: accent }}
        >
          <FaceIDIcon />
          Reveal
        </SecondaryButton>
      </div>
    </div>
  );
}

export function Key({ setView, accent = DEFAULT_ACCENT }: { setView: SetView; accent?: string }) {
  return (
    <div>
      <div className="px-2">
        <Header
          icon={<RecoveryPhraseIcon />}
          title="Private Key"
          description="Your Private Key is the key used to back up your wallet. Keep it secret and secure at all times."
        />
        <ul className="mt-6 space-y-4 border-t border-border pt-6">
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <ShieldIcon />
            Keep your private key safe
          </li>
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <PassIcon />
            Don’t share it with anyone else
          </li>
          <li className="flex items-center gap-3 text-[15px] font-semibold text-muted-foreground md:font-medium">
            <BannedIcon />
            If you lose it, we can’t recover it
          </li>
        </ul>
      </div>
      <div className="mt-7 flex gap-4">
        <SecondaryButton onClick={() => setView("default")} className="bg-secondary text-foreground">
          Cancel
        </SecondaryButton>
        <SecondaryButton
          onClick={() => setView("default")}
          className="text-primary-foreground"
          style={{ backgroundColor: accent }}
        >
          <FaceIDIcon />
          Reveal
        </SecondaryButton>
      </div>
    </div>
  );
}

export function RemoveWallet({
  setView,
  danger = DEFAULT_DANGER,
}: {
  setView: SetView;
  danger?: string;
}) {
  return (
    <div>
      <div className="px-2">
        <Header
          icon={<DangerIcon />}
          title="Are you sure?"
          description="You haven’t backed up your wallet yet. If you remove it, you could lose access forever. We suggest tapping and backing up your wallet first with a valid recovery method."
        />
        <div className="mt-7 flex gap-4">
          <SecondaryButton onClick={() => setView("default")} className="bg-secondary text-foreground">
            Cancel
          </SecondaryButton>
          <SecondaryButton
            onClick={() => setView("default")}
            className="text-destructive-foreground"
            style={{ backgroundColor: danger }}
          >
            Continue
          </SecondaryButton>
        </div>
      </div>
    </div>
  );
}

export function DefaultView({
  setView,
  title = "Options",
  danger = DEFAULT_DANGER,
}: {
  setView: SetView;
  title?: string;
  danger?: string;
}) {
  const customDanger = danger !== DEFAULT_DANGER;
  return (
    <>
      <header className="mb-4 flex h-[72px] items-center border-b border-border pl-2">
        <h2 className="text-[19px] font-semibold text-foreground md:font-medium">{title}</h2>
      </header>
      <div className="space-y-3">
        <Button onClick={() => setView("key")}>
          <LockIcon />
          View Private Key
        </Button>
        <Button onClick={() => setView("phrase")}>
          <PhraseIcon />
          View Recovery Phrase
        </Button>
        <button
          type="button"
          data-vaul-no-drag=""
          className={clsx(
            "focus-visible:shadow-focus-ring-button flex h-12 w-full items-center gap-[15px] rounded-xl px-4 text-[17px] font-semibold transition-transform focus:scale-95 active:scale-95 md:font-medium",
            !customDanger && "bg-destructive-soft text-destructive-soft-foreground"
          )}
          style={
            customDanger
              ? {
                  color: danger,
                  backgroundColor: `color-mix(in oklab, ${danger} 12%, transparent)`,
                }
              : undefined
          }
          onClick={() => setView("remove")}
        >
          <WarningIcon />
          Remove Wallet
        </button>
      </div>
    </>
  );
}

export function buildDefaultFamilyDrawerViews(
  title: string,
  accent: string,
  danger: string
): Record<string, FamilyDrawerView> {
  return {
    default: ({ setView }) => <DefaultView setView={setView} title={title} danger={danger} />,
    remove: ({ setView }) => <RemoveWallet setView={setView} danger={danger} />,
    phrase: ({ setView }) => <Phrase setView={setView} accent={accent} />,
    key: ({ setView }) => <Key setView={setView} accent={accent} />,
  };
}
