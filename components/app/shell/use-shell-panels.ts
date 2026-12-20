import * as React from "react";
import { type RightTab } from "@/components/app/right-panel";
import { type SettingsTab } from "@/components/app/settings-dialog";

interface ShellPanelsOptions {
  activeConversationId: string | null;
}

export function useShellPanels({
  activeConversationId,
}: ShellPanelsOptions) {
  const [showSidebar, setShowSidebar] = React.useState(true);
  const [showEditor, setShowEditor] = React.useState(false);
  const [rightTab, setRightTab] = React.useState<RightTab>("overview");
  const [activeUiReference, setActiveUiReference] =
    React.useState<import("@/lib/types").UiReferenceShowcaseItem | null>(null);
  const [activeProposalId, setActiveProposalId] = React.useState<string | null>(null);
  const [externalDraftInsert, setExternalDraftInsert] = React.useState<{
    id: number;
    text: string;
  } | null>(null);
  const [activeQuestion, setActiveQuestion] = React.useState<
    import("@/lib/types").UserQuestionItem | null
  >(null);

  React.useEffect(() => {
    setActiveQuestion(null);
  }, [activeConversationId]);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [settingsTab, setSettingsTab] = React.useState<SettingsTab>("general");
  const [customProviderSignal, setCustomProviderSignal] = React.useState(0);

  return {
    showSidebar,
    setShowSidebar,
    showEditor,
    setShowEditor,
    rightTab,
    setRightTab,
    activeUiReference,
    setActiveUiReference,
    activeProposalId,
    setActiveProposalId,
    externalDraftInsert,
    setExternalDraftInsert,
    activeQuestion,
    setActiveQuestion,
    cmdOpen,
    setCmdOpen,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    customProviderSignal,
    setCustomProviderSignal,
  };
}
