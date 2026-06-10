import {
  AI_AGENT_PORT,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_SYSTEM_PROMPT,
  OPENROUTER_API_KEY,
  isAgentRequest,
  runChatCompletion,
  type AgentEvent,
  type AgentRequest,
  type AgentResult,
  type AgentState,
} from '@/lib/ai-agent';

const agentPorts = new Set<Browser.runtime.Port>();
let currentAbortController: AbortController | undefined;

let agentState: AgentState = {
  configured: Boolean(OPENROUTER_API_KEY),
  model: DEFAULT_OPENROUTER_MODEL,
  running: false,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

export default defineBackground(() => {
  void setupSidePanel();

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== AI_AGENT_PORT) {
      return;
    }

    agentPorts.add(port);
    port.onDisconnect.addListener(() => {
      agentPorts.delete(port);
    });
  });

  browser.runtime.onMessage.addListener((message: unknown) => {
    if (!isAgentRequest(message)) {
      return undefined;
    }

    return handleAgentRequest(message);
  });
});

async function setupSidePanel(): Promise<void> {
  if (!browser.sidePanel) {
    return;
  }

  await browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

async function handleAgentRequest(
  message: AgentRequest,
): Promise<AgentResult | AgentState | { ok: true }> {
  if (message.action === 'getState') {
    return sanitizeAgentState(agentState);
  }

  if (message.action === 'stop') {
    if (!agentState.running) {
      return { ok: true };
    }

    currentAbortController?.abort();
    agentState = {
      ...agentState,
      running: false,
      lastError: 'Stopped by user.',
    };
    broadcastAgentEvent({ type: 'agent:stopped' });
    return { ok: true };
  }

  if (message.action === 'chat') {
    if (agentState.running) {
      return { ok: false, error: 'Assistant is already generating a reply.' };
    }

    if (!message.messages.length) {
      return { ok: false, error: 'At least one chat message is required.' };
    }

    agentState = {
      ...agentState,
      configured: Boolean(OPENROUTER_API_KEY),
      model: DEFAULT_OPENROUTER_MODEL,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      running: true,
      lastError: undefined,
    };

    try {
      currentAbortController = new AbortController();
      const result = await runChatCompletion({
        messages: message.messages,
        targetTabId: message.targetTabId,
        reasoningEffort: message.reasoningEffort,
        signal: currentAbortController.signal,
        onEvent: broadcastAgentEvent,
      });

      agentState = {
        ...agentState,
        running: false,
        model: result.model,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        lastReply: result.reply,
      };

      broadcastAgentEvent({ type: 'agent:done', result });
      return result;
    } catch (error) {
      const errorMessage = toErrorMessage(error);
      const wasAborted = currentAbortController?.signal.aborted;
      agentState = {
        ...agentState,
        running: false,
        lastError: wasAborted ? 'Stopped by user.' : errorMessage,
      };

      if (wasAborted) {
        return { ok: false, error: 'Stopped by user.' };
      }

      broadcastAgentEvent({ type: 'agent:error', error: errorMessage });
      return { ok: false, error: errorMessage };
    } finally {
      currentAbortController = undefined;
    }
  }

  return { ok: false, error: 'Unsupported agent action.' };
}

function broadcastAgentEvent(event: AgentEvent): void {
  for (const port of agentPorts) {
    try {
      port.postMessage(event);
    } catch {
      agentPorts.delete(port);
    }
  }
}

function sanitizeAgentState(state: AgentState): AgentState {
  return {
    configured: state.configured,
    model: state.model,
    running: state.running,
    systemPrompt: state.systemPrompt,
    lastReply: state.lastReply,
    lastError: state.lastError,
  };
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === 'string' ? error : 'Unknown error';
}
