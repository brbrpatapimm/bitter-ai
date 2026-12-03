export type EventSource = "user" | "agent" | "environment";

export type AgentLifecycleState =
  | "idle"
  | "running"
  | "finished"
  | "stuck"
  | "max_iterations"
  | "aborted"
  | "error";

export interface BaseAgentEvent {
  id: number;
  timestamp: string;
  source: EventSource;
}

export interface MessageEvent extends BaseAgentEvent {
  kind: "message";
  role: "user" | "assistant" | "system";
  content: string;
}

export interface ActionEvent extends BaseAgentEvent {
  kind: "action";
  toolCallId: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface ObservationEvent extends BaseAgentEvent {
  kind: "observation";
  toolCallId: string;
  tool: string;
  blocked?: boolean;
  output: unknown;
}

export interface StateChangeEvent extends BaseAgentEvent {
  kind: "state_change";
  state: AgentLifecycleState;
  reason?: string;
}

export interface ErrorEvent extends BaseAgentEvent {
  kind: "error";
  message: string;
  code?: string;
}

export interface FinishEvent extends BaseAgentEvent {
  kind: "finish";
  status: AgentLifecycleState;
  finalResponse: string;
  iterations: number;
  toolCallsCount: number;
}

export type AgentEvent =
  | MessageEvent
  | ActionEvent
  | ObservationEvent
  | StateChangeEvent
  | ErrorEvent
  | FinishEvent;

export type AgentEventDraft =
  | Omit<MessageEvent, "id" | "timestamp">
  | Omit<ActionEvent, "id" | "timestamp">
  | Omit<ObservationEvent, "id" | "timestamp">
  | Omit<StateChangeEvent, "id" | "timestamp">
  | Omit<ErrorEvent, "id" | "timestamp">
  | Omit<FinishEvent, "id" | "timestamp">;

export type EventListener = (event: AgentEvent) => void;

/**
 * Append-only typed event stream for Bitter Agent SDK's EventStream architecture.
 */
export class EventStream {
  private events: AgentEvent[] = [];
  private listeners = new Set<EventListener>();
  private nextId = 1;

  emit(draft: AgentEventDraft): AgentEvent {
    const event: AgentEvent = {
      ...draft,
      id: this.nextId++,
      timestamp: new Date().toISOString(),
    } as AgentEvent;

    this.events.push(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors from the execution loop
      }
    }
    return event;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getHistory(): readonly AgentEvent[] {
    return this.events;
  }

  filter<K extends AgentEvent["kind"]>(kind: K): Array<Extract<AgentEvent, { kind: K }>> {
    return this.events.filter(
      (event): event is Extract<AgentEvent, { kind: K }> => event.kind === kind
    );
  }

  toJsonLines(): string {
    return this.events.map((event) => JSON.stringify(event)).join("\n");
  }
}
