import './style.css';
import {
  AI_AGENT_MESSAGE,
  AI_AGENT_PORT,
  type AgentEvent,
  type AgentResult,
  type AgentState,
  type ChatMessage,
} from '@/lib/agent-protocol';

const app = document.querySelector<HTMLElement>('#app');

if (!app) {
  throw new Error('Missing #app');
}

type ChatItem = ChatMessage & {
  kind: 'chat';
  pending?: boolean;
};

type ThinkingItem = {
  kind: 'thinking';
  content: string;
};

type ToolItem = {
  kind: 'tool';
  name: string;
  input?: unknown;
  result?: unknown;
  error?: string;
};

type TranscriptItem = ChatItem | ThinkingItem | ToolItem;

type ChatSession = {
  id: string;
  title: string;
  transcript: TranscriptItem[];
  createdAt: number;
  updatedAt: number;
};

type StoredChatState = {
  activeChatId?: string;
  chats?: ChatSession[];
};

const CHAT_STORAGE_KEY = 'browser-ai:chat-sessions';
const UNTITLED_CHAT = 'New chat';

let chats: ChatSession[] = [];
let activeChatId = '';
let isRunning = false;
let runningChatId: string | undefined;
let isHistoryOpen = false;

app.innerHTML = `
  <main class="chat-shell">
    <nav class="chat-tabs" aria-label="Chats">
      <div class="tab-list"></div>
      <button class="tab-action new-chat" type="button" aria-label="New chat">+</button>
      <button class="tab-action history-toggle" type="button" aria-label="Open history">History</button>
    </nav>

    <section class="history-panel" hidden>
      <div class="history-header">
        <p>History</p>
        <button class="history-close" type="button" aria-label="Close history">×</button>
      </div>
      <div class="history-list"></div>
    </section>

    <section class="messages" aria-live="polite"></section>

    <form class="composer">
      <label class="sr-only" for="prompt">Prompt</label>
      <textarea id="prompt" name="prompt" rows="4" placeholder="Enter a prompt"></textarea>
      <button type="submit">Send</button>
    </form>
  </main>
`;

const maybeMessageList = app.querySelector<HTMLElement>('.messages');
const maybeForm = app.querySelector<HTMLFormElement>('.composer');
const maybePromptInput = app.querySelector<HTMLTextAreaElement>('#prompt');
const maybeActionButton = app.querySelector<HTMLButtonElement>('button[type="submit"]');
const maybeTabList = app.querySelector<HTMLElement>('.tab-list');
const maybeNewChatButton = app.querySelector<HTMLButtonElement>('.new-chat');
const maybeHistoryToggle = app.querySelector<HTMLButtonElement>('.history-toggle');
const maybeHistoryPanel = app.querySelector<HTMLElement>('.history-panel');
const maybeHistoryList = app.querySelector<HTMLElement>('.history-list');
const maybeHistoryClose = app.querySelector<HTMLButtonElement>('.history-close');

if (
  !maybeMessageList ||
  !maybeForm ||
  !maybePromptInput ||
  !maybeActionButton ||
  !maybeTabList ||
  !maybeNewChatButton ||
  !maybeHistoryToggle ||
  !maybeHistoryPanel ||
  !maybeHistoryList ||
  !maybeHistoryClose
) {
  throw new Error('Missing sidepanel controls');
}

const messageList = maybeMessageList;
const form = maybeForm;
const promptInput = maybePromptInput;
const actionButton = maybeActionButton;
const tabList = maybeTabList;
const newChatButton = maybeNewChatButton;
const historyToggle = maybeHistoryToggle;
const historyPanel = maybeHistoryPanel;
const historyList = maybeHistoryList;
const historyClose = maybeHistoryClose;

const port = browser.runtime.connect({ name: AI_AGENT_PORT });

port.onMessage.addListener((event: AgentEvent) => {
  const chat = runningChatId ? getChatById(runningChatId) : getActiveChat();
  if (!chat) {
    return;
  }

  if (event.type === 'agent:start') {
    isRunning = true;
    setComposerState();
    renderTabs();
    return;
  }

  if (event.type === 'agent:reasoning-delta') {
    appendThinkingDelta(chat, event.content);
    return;
  }

  if (event.type === 'agent:tool-call') {
    chat.transcript.push({ kind: 'tool', name: event.name, input: event.input });
    touchChat(chat);
    renderMessages();
    void saveSessions();
    return;
  }

  if (event.type === 'agent:tool-result') {
    const toolItem = getPendingToolItem(chat, event.name);
    if (toolItem) {
      toolItem.result = event.result;
    } else {
      chat.transcript.push({ kind: 'tool', name: event.name, result: event.result });
    }

    touchChat(chat);
    renderMessages();
    void saveSessions();
    return;
  }

  if (event.type === 'agent:tool-error') {
    const toolItem = getPendingToolItem(chat, event.name);
    if (toolItem) {
      toolItem.error = event.error;
    } else {
      chat.transcript.push({ kind: 'tool', name: event.name, error: event.error });
    }

    touchChat(chat);
    renderMessages();
    void saveSessions();
    return;
  }

  if (event.type === 'agent:model-delta') {
    appendAssistantDelta(chat, event.content);
    return;
  }

  if (event.type === 'agent:done') {
    const assistant = getPendingAssistantItem(chat);
    if (assistant) {
      assistant.pending = false;
      if (!assistant.content.trim()) {
        assistant.content = event.result.reply;
      }
    } else if (event.result.reply.trim()) {
      chat.transcript.push({ kind: 'chat', role: 'assistant', content: event.result.reply });
    }

    isRunning = false;
    runningChatId = undefined;
    touchChat(chat);
    setComposerState();
    renderAll();
    void saveSessions();
    return;
  }

  if (event.type === 'agent:stopped') {
    markPendingAssistantDone(chat);
    chat.transcript.push({ kind: 'chat', role: 'assistant', content: 'Stopped.' });
    isRunning = false;
    runningChatId = undefined;
    touchChat(chat);
    setComposerState();
    renderAll();
    void saveSessions();
    return;
  }

  if (event.type === 'agent:error') {
    markPendingAssistantDone(chat);
    chat.transcript.push({ kind: 'chat', role: 'assistant', content: event.error });
    isRunning = false;
    runningChatId = undefined;
    touchChat(chat);
    setComposerState();
    renderAll();
    void saveSessions();
  }
});

void loadInitialState();

form.addEventListener('submit', (event) => {
  event.preventDefault();

  if (isRunning) {
    void stopAgent();
    return;
  }

  void sendPrompt();
});

promptInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (!isRunning) {
      void sendPrompt();
    }
  }
});

newChatButton.addEventListener('click', () => {
  const chat = createChatSession();
  chats.unshift(chat);
  activeChatId = chat.id;
  isHistoryOpen = false;
  renderAll();
  void saveSessions();
  promptInput.focus();
});

historyToggle.addEventListener('click', () => {
  isHistoryOpen = !isHistoryOpen;
  renderHistory();
});

historyClose.addEventListener('click', () => {
  isHistoryOpen = false;
  renderHistory();
});

tabList.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const deleteButton = target.closest<HTMLButtonElement>('[data-delete-chat]');
  if (deleteButton) {
    event.stopPropagation();
    deleteChat(deleteButton.dataset.deleteChat || '');
    return;
  }

  const tab = target.closest<HTMLButtonElement>('[data-chat-id]');
  if (tab) {
    activateChat(tab.dataset.chatId || '');
  }
});

historyList.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const deleteButton = target.closest<HTMLButtonElement>('[data-delete-chat]');
  if (deleteButton) {
    event.stopPropagation();
    deleteChat(deleteButton.dataset.deleteChat || '');
    return;
  }

  const item = target.closest<HTMLButtonElement>('[data-chat-id]');
  if (item) {
    activateChat(item.dataset.chatId || '');
    isHistoryOpen = false;
    renderHistory();
  }
});

async function loadInitialState(): Promise<void> {
  await loadSessions();

  const state = await browser.runtime.sendMessage({
    type: AI_AGENT_MESSAGE,
    action: 'getState',
  }) as AgentState;

  isRunning = state.running;
  runningChatId = isRunning ? activeChatId : undefined;
  setComposerState();
  renderAll();
}

async function loadSessions(): Promise<void> {
  const stored = await browser.storage.local.get(CHAT_STORAGE_KEY) as Record<string, StoredChatState | undefined>;
  const state = stored[CHAT_STORAGE_KEY];
  chats = Array.isArray(state?.chats) ? normalizeStoredChats(state.chats) : [];

  if (!chats.length) {
    chats = [createChatSession()];
  }

  activeChatId = state?.activeChatId && chats.some((chat) => chat.id === state.activeChatId)
    ? state.activeChatId
    : chats[0].id;

  await saveSessions();
}

async function saveSessions(): Promise<void> {
  await browser.storage.local.set({
    [CHAT_STORAGE_KEY]: {
      activeChatId,
      chats,
    } satisfies StoredChatState,
  });
}

async function sendPrompt(): Promise<void> {
  const content = promptInput.value.trim();
  const chat = getActiveChat();
  if (!content || isRunning || !chat) {
    return;
  }

  const isFirstUserMessage = !chat.transcript.some((item) => item.kind === 'chat' && item.role === 'user');
  chat.transcript.push({ kind: 'chat', role: 'user', content });
  touchChat(chat);
  promptInput.value = '';
  isRunning = true;
  runningChatId = chat.id;
  setComposerState();
  renderAll();
  void saveSessions();

  if (isFirstUserMessage) {
    chat.title = titleFromPrompt(content);
    renderAll();
    void saveSessions();
  }

  const result = await browser.runtime.sendMessage({
    type: AI_AGENT_MESSAGE,
    action: 'chat',
    messages: getChatHistory(chat),
  }) as AgentResult;

  if (!result.ok && result.error !== 'Stopped by user.') {
    const targetChat = getChatById(chat.id);
    if (targetChat) {
      markPendingAssistantDone(targetChat);
      targetChat.transcript.push({ kind: 'chat', role: 'assistant', content: result.error });
      touchChat(targetChat);
    }

    isRunning = false;
    runningChatId = undefined;
    setComposerState();
    renderAll();
    void saveSessions();
  }
}

async function stopAgent(): Promise<void> {
  await browser.runtime.sendMessage({
    type: AI_AGENT_MESSAGE,
    action: 'stop',
  });
}

function createChatSession(): ChatSession {
  const now = Date.now();
  return {
    id: `chat-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: UNTITLED_CHAT,
    transcript: [],
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeStoredChats(value: ChatSession[]): ChatSession[] {
  return value
    .filter((chat) => chat && typeof chat.id === 'string')
    .map((chat) => ({
      id: chat.id,
      title: chat.title || UNTITLED_CHAT,
      transcript: Array.isArray(chat.transcript) ? chat.transcript : [],
      createdAt: typeof chat.createdAt === 'number' ? chat.createdAt : Date.now(),
      updatedAt: typeof chat.updatedAt === 'number' ? chat.updatedAt : Date.now(),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function activateChat(chatId: string): void {
  if (!chatId || activeChatId === chatId || !getChatById(chatId)) {
    return;
  }

  activeChatId = chatId;
  renderAll();
  void saveSessions();
}

function deleteChat(chatId: string): void {
  if (!chatId || runningChatId === chatId) {
    return;
  }

  chats = chats.filter((chat) => chat.id !== chatId);

  if (!chats.length) {
    chats = [createChatSession()];
  }

  if (!getChatById(activeChatId)) {
    activeChatId = chats[0].id;
  }

  renderAll();
  void saveSessions();
}

function getActiveChat(): ChatSession | undefined {
  return getChatById(activeChatId);
}

function getChatById(chatId: string): ChatSession | undefined {
  return chats.find((chat) => chat.id === chatId);
}

function touchChat(chat: ChatSession): void {
  chat.updatedAt = Date.now();
  chats = [
    chat,
    ...chats.filter((candidate) => candidate.id !== chat.id),
  ];
}

function getChatHistory(chat: ChatSession): ChatMessage[] {
  return chat.transcript
    .filter((item): item is ChatItem => item.kind === 'chat' && !item.pending)
    .map(({ role, content }) => ({ role, content }));
}

function appendAssistantDelta(chat: ChatSession, content: string): void {
  const last = chat.transcript.at(-1);
  if (last?.kind === 'chat' && last.role === 'assistant' && last.pending) {
    last.content += content;
  } else {
    chat.transcript.push({ kind: 'chat', role: 'assistant', content, pending: true });
  }

  touchChat(chat);
  renderMessages();
  void saveSessions();
}

function appendThinkingDelta(chat: ChatSession, content: string): void {
  const last = chat.transcript.at(-1);
  if (last?.kind === 'thinking') {
    last.content += content;
  } else {
    chat.transcript.push({ kind: 'thinking', content });
  }

  touchChat(chat);
  renderMessages();
  void saveSessions();
}

function getPendingToolItem(chat: ChatSession, name: string): ToolItem | undefined {
  return chat.transcript.findLast(
    (item): item is ToolItem =>
      item.kind === 'tool' && item.name === name && item.result === undefined && item.error === undefined,
  );
}

function getPendingAssistantItem(chat: ChatSession): ChatItem | undefined {
  return chat.transcript.findLast(
    (item): item is ChatItem => item.kind === 'chat' && item.role === 'assistant' && item.pending === true,
  );
}

function markPendingAssistantDone(chat: ChatSession): void {
  const assistant = getPendingAssistantItem(chat);
  if (assistant) {
    assistant.pending = false;
  }
}

function setComposerState(): void {
  promptInput.disabled = isRunning;
  actionButton.textContent = isRunning ? 'Stop' : 'Send';
  actionButton.classList.toggle('stop', isRunning);
}

function renderAll(): void {
  renderTabs();
  renderHistory();
  renderMessages();
}

function renderTabs(): void {
  tabList.innerHTML = chats.map((chat) => `
    <div class="chat-tab ${chat.id === activeChatId ? 'active' : ''}">
      <button class="chat-tab-main" type="button" data-chat-id="${escapeHtml(chat.id)}">
        <span>${escapeHtml(displayTitle(chat))}</span>
      </button>
      <button class="delete-chat" type="button" data-delete-chat="${escapeHtml(chat.id)}" aria-label="Delete ${escapeHtml(displayTitle(chat))}">×</button>
    </div>
  `).join('');
}

function renderHistory(): void {
  historyPanel.hidden = !isHistoryOpen;
  historyToggle.classList.toggle('active', isHistoryOpen);

  if (!isHistoryOpen) {
    return;
  }

  historyList.innerHTML = chats.map((chat) => `
    <div class="history-row">
      <button class="history-item ${chat.id === activeChatId ? 'active' : ''}" type="button" data-chat-id="${escapeHtml(chat.id)}">
        <span>${escapeHtml(displayTitle(chat))}</span>
        <small>${escapeHtml(formatChatDate(chat.updatedAt))}</small>
      </button>
      <button class="delete-chat" type="button" data-delete-chat="${escapeHtml(chat.id)}" aria-label="Delete ${escapeHtml(displayTitle(chat))}">×</button>
    </div>
  `).join('');
}

function renderMessages(): void {
  const chat = getActiveChat();
  const transcript = chat?.transcript || [];

  if (!transcript.length) {
    messageList.innerHTML = `
      <div class="empty-state">
        <p>Ask anything. The agent can inspect, scroll, click, type, and navigate this tab.</p>
      </div>
    `;
    return;
  }

  messageList.innerHTML = transcript.map(renderTranscriptItem).join('');
  messageList.scrollTop = messageList.scrollHeight;
}

function renderTranscriptItem(item: TranscriptItem): string {
  if (item.kind === 'thinking') {
    return `
      <article class="thinking-message">
        <p class="message-content muted">${escapeHtml(item.content)}</p>
      </article>
    `;
  }

  if (item.kind === 'tool') {
    const payload = formatToolPayload(item.error ?? item.result ?? item.input ?? 'Running...');
    return `
      <article class="tool-message">
        <p class="tool-line">
          <span>${escapeHtml(item.name)}</span>
          <code class="${item.error ? 'tool-error' : ''}">${escapeHtml(payload)}</code>
        </p>
      </article>
    `;
  }

  return `
    <article class="message ${item.role === 'user' ? 'user-message' : 'assistant-message'}">
      <p class="message-content">${escapeHtml(item.content || 'Thinking...')}</p>
    </article>
  `;
}

function displayTitle(chat: ChatSession): string {
  return chat.title || UNTITLED_CHAT;
}

function titleFromPrompt(message: string): string {
  const words = message
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials = words.slice(0, 4).map((word) => word[0]?.toUpperCase()).join('');

  return initials || message.trim().slice(0, 4).toUpperCase() || UNTITLED_CHAT;
}

function formatChatDate(value: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(value);
}

function formatToolPayload(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  return JSON.stringify(value);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
