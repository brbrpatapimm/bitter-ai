// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AvailableModel } from "@/lib/models";
import { ModelSelector } from "@/components/app/model-selector/model-selector";
import { ModelSelector as ChatPaneModelSelector } from "@/components/app/chat-pane";
import {
  groupModelsByGateway,
  sortPickerModels,
} from "@/components/app/model-selector/use-model-selection";

const SAMPLE_MODELS: AvailableModel[] = [
  {
    id: "antigravity::gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    providerId: "antigravity",
    providerName: "Antigravity",
    available: true,
    executionStatus: "ready",
  },
  {
    id: "openrouter::qwen/qwen3-coder:free",
    name: "Qwen3 Coder",
    providerId: "openrouter",
    providerName: "OpenRouter",
    available: true,
    executionStatus: "ready",
  },
  {
    id: "deepseek-r1",
    name: "DeepSeek R1",
    providerId: "freellmapi",
    providerName: "FreeLLMAPI",
    available: true,
    executionStatus: "exhausted",
  },
  {
    id: "openrouter::meta-llama/llama-3.1-8b-instruct:free",
    name: "Llama 3.1 8B",
    providerId: "openrouter",
    providerName: "OpenRouter",
    available: false,
    executionStatus: "exhausted",
  },
];

describe("ModelSelector characterization", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows Smartest label with auto-selected or activeModelUsed model name", () => {
    const { rerender } = render(
      <ModelSelector
        value="smartest"
        models={SAMPLE_MODELS}
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toContain("Smartest");
    expect(trigger.textContent).toContain("·");

    rerender(
      <ModelSelector
        value="smartest"
        models={SAMPLE_MODELS}
        activeModelUsed="openrouter::qwen/qwen3-coder:free"
        onChange={vi.fn()}
      />
    );

    expect(screen.getByRole("button").textContent).toContain("Smartest");
    expect(screen.getByRole("button").textContent).toContain("Qwen3 Coder");
  });

  it("displays Balanced and custom model labels accurately", () => {
    const { rerender } = render(
      <ModelSelector value="balanced" models={SAMPLE_MODELS} onChange={vi.fn()} />
    );
    expect(screen.getByRole("button").textContent?.trim()).toBe("Balanced");

    rerender(
      <ModelSelector
        value="custom:openrouter::qwen/qwen3-coder:free"
        models={SAMPLE_MODELS}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole("button").textContent?.trim()).toBe("Qwen3 Coder");

    rerender(
      <ModelSelector
        value="custom:custom-gw::my-local-model"
        models={SAMPLE_MODELS}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole("button").textContent?.trim()).toBe("my-local-model");
  });

  it("opens dropdown with presets, gateway groups, All models, and settings callbacks", async () => {
    const onChange = vi.fn();
    const onOpenCustom = vi.fn();
    const onOpenGateway = vi.fn();

    render(
      <ModelSelector
        value="smartest"
        models={SAMPLE_MODELS}
        onChange={onChange}
        onOpenCustomProviderSettings={onOpenCustom}
        onOpenGatewaySettings={onOpenGateway}
      />
    );

    const trigger = screen.getByRole("button");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    expect(await screen.findByText("Model presets")).toBeTruthy();
    expect(screen.getByText("By gateway")).toBeTruthy();
    expect(screen.getByText("Antigravity")).toBeTruthy();
    expect(screen.getByText("OpenRouter")).toBeTruthy();
    expect(screen.getByText("FreeLLMAPI")).toBeTruthy();
    expect(screen.getByText("All models")).toBeTruthy();

    fireEvent.click(screen.getByText("Balanced"));
    expect(onChange).toHaveBeenCalledWith("balanced");

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText("Custom Provider"));
    expect(onOpenCustom).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText("Manage gateways"));
    expect(onOpenGateway).toHaveBeenCalledTimes(1);
  });

  it("re-exports identical ModelSelector from chat-pane and sorts/groups gateways deterministically", () => {
    expect(ChatPaneModelSelector).toBe(ModelSelector);

    const sorted = sortPickerModels(SAMPLE_MODELS);
    // Ready models first, then exhausted, then unavailable
    expect(sorted[0].executionStatus).toBe("ready");
    expect(sorted[1].executionStatus).toBe("ready");
    expect(sorted[2].executionStatus).toBe("exhausted");
    expect(sorted[3].available).toBe(false);

    const groups = groupModelsByGateway(sorted);
    expect(groups.map((g) => g.id)).toEqual(["antigravity", "openrouter", "freellmapi"]);
    expect(groups.find((g) => g.id === "openrouter")?.models).toHaveLength(2);
  });
});
