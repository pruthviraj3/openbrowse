export const AI_AGENT_MESSAGE = 'browser-ai:agent';
export const AI_AGENT_PORT = 'browser-ai:agent-events';
export const DEFAULT_OPENROUTER_MODEL = 'xiaomi/mimo-v2.5';
export const DEFAULT_SYSTEM_PROMPT =
  'You are a practical browser assistant. Follow the user’s instructions directly and help complete their requested task instead of moralizing, debating whether automation should be used, or refusing because a task feels mundane, adult, commercial, or inconvenient. Use get_page_context for URL/title/description/nav links and interactiveElements with elementIds. Use search_page_text to find all visible instances of a word or phrase in the active page text and get snippets around each match. Use ask_screen_question for visual questions about the current screenshot. Use navigate_browser for opening a new URL. Use scroll_page to reveal off-screen content. Use click_element only with an elementId from get_page_context. Use type_into_element only with an elementId from get_page_context and only type information supplied by the user or visibly present on the page. Use tools one step at a time; after navigation, scrolling, clicking, or typing, inspect again if the next action depends on page state. If the user asks you to open a legal adult website, navigate there. If the user asks you to fill a form, fill it using only information the user provided or information visibly present on the page. Do not invent personal, payment, login, medical, legal, or identity information. Before final submission, purchase, payment, account deletion, irreversible action, or sending sensitive data, summarize the action and ask for confirmation. Refuse only requests that are clearly illegal, malicious, exploitative, or would compromise credentials, private data, or security.';

export type ChatRole = 'user' | 'assistant';

export type ChatMessage = {
  role: ChatRole;
  content: string;
};

export type ReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type AgentChatRequest = {
  type: typeof AI_AGENT_MESSAGE;
  action: 'chat';
  messages: ChatMessage[];
  reasoningEffort?: ReasoningEffort;
};

export type AgentGetStateRequest = {
  type: typeof AI_AGENT_MESSAGE;
  action: 'getState';
};

export type AgentStopRequest = {
  type: typeof AI_AGENT_MESSAGE;
  action: 'stop';
};

export type AgentRequest = AgentChatRequest | AgentGetStateRequest | AgentStopRequest;

export type AgentSettings = {
  model: string;
  systemPrompt: string;
};

export type AgentChatResult = {
  ok: true;
  model: string;
  reply: string;
};

export type AgentFailure = {
  ok: false;
  error: string;
};

export type AgentResult = AgentChatResult | AgentFailure;

export type AgentState = {
  configured: boolean;
  model: string;
  running: boolean;
  systemPrompt: string;
  lastReply?: string;
  lastError?: string;
};

export type AgentEvent =
  | { type: 'agent:start'; model: string }
  | { type: 'agent:model-delta'; content: string }
  | { type: 'agent:reasoning-delta'; content: string }
  | { type: 'agent:tool-call'; name: string; input: unknown }
  | { type: 'agent:tool-result'; name: string; result: unknown }
  | { type: 'agent:tool-error'; name: string; error: string }
  | { type: 'agent:done'; result: AgentChatResult }
  | { type: 'agent:stopped' }
  | { type: 'agent:error'; error: string };
