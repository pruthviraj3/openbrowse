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
  focusTabId?: number;
  focusTabTitle?: string;
  focusTabUrl?: string;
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
let stoppingForScreenshotChoiceChatId: string | undefined;

app.innerHTML = `
  <main class="sidepanel-shell">
    <header class="panel-header">
      <nav class="chat-tabs" aria-label="Recent chats">
        <div class="tab-list"></div>
      </nav>
      <div class="header-actions">
        <button class="icon-button history-toggle" type="button" aria-label="Open history" title="History">
          <span aria-hidden="true">⌘</span>
        </button>
        <button class="icon-button new-chat" type="button" aria-label="New chat" title="New chat">
          <span aria-hidden="true">+</span>
        </button>
      </div>
    </header>

    <section class="history-panel" hidden>
      <div class="history-header">
        <div>
          <p>History</p>
          <span class="history-count">0 threads</span>
        </div>
        <button class="icon-button history-close" type="button" aria-label="Close history" title="Close history">
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div class="history-list"></div>
    </section>

    <section class="messages" aria-live="polite"></section>

    <form class="composer">
      <label class="sr-only" for="prompt">Prompt</label>
      <textarea id="prompt" name="prompt" rows="4" placeholder="Ask the current tab to do something"></textarea>
      <div class="composer-footer">
        <span class="composer-hint">Cmd/Ctrl Enter</span>
        <div class="composer-actions">
          <button class="focus-lock" type="button" aria-pressed="false">Focus Lock</button>
          <button type="submit">Send</button>
        </div>
      </div>
    </form>
  </main>
`;

const maybeMessageList = app.querySelector<HTMLElement>('.messages');
const maybeForm = app.querySelector<HTMLFormElement>('.composer');
const maybePromptInput = app.querySelector<HTMLTextAreaElement>('#prompt');
const maybeActionButton = app.querySelector<HTMLButtonElement>('button[type="submit"]');
const maybeFocusLockButton = app.querySelector<HTMLButtonElement>('.focus-lock');
const maybeTabList = app.querySelector<HTMLElement>('.tab-list');
const maybeNewChatButton = app.querySelector<HTMLButtonElement>('.new-chat');
const maybeHistoryToggle = app.querySelector<HTMLButtonElement>('.history-toggle');
const maybeHistoryPanel = app.querySelector<HTMLElement>('.history-panel');
const maybeHistoryList = app.querySelector<HTMLElement>('.history-list');
const maybeHistoryClose = app.querySelector<HTMLButtonElement>('.history-close');
const maybeHistoryCount = app.querySelector<HTMLElement>('.history-count');

if (
  !maybeMessageList ||
  !maybeForm ||
  !maybePromptInput ||
  !maybeActionButton ||
  !maybeFocusLockButton ||
  !maybeTabList ||
  !maybeNewChatButton ||
  !maybeHistoryToggle ||
  !maybeHistoryPanel ||
  !maybeHistoryList ||
  !maybeHistoryClose ||
  !maybeHistoryCount
) {
  throw new Error('Missing sidepanel controls');
}

const messageList = maybeMessageList;
const form = maybeForm;
const promptInput = maybePromptInput;
const actionButton = maybeActionButton;
const focusLockButton = maybeFocusLockButton;
const tabList = maybeTabList;
const newChatButton = maybeNewChatButton;
const historyToggle = maybeHistoryToggle;
const historyPanel = maybeHistoryPanel;
const historyList = maybeHistoryList;
const historyClose = maybeHistoryClose;
const historyCount = maybeHistoryCount;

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
    if (event.name === 'inspect_screen' && isScreenshotFocusError({ kind: 'tool', name: event.name, error: event.error })) {
      stoppingForScreenshotChoiceChatId = chat.id;
      void stopAgent();
    }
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
    const stoppedForScreenshotChoice = stoppingForScreenshotChoiceChatId === chat.id;
    stoppingForScreenshotChoiceChatId = undefined;
    if (!stoppedForScreenshotChoice) {
      chat.transcript.push({ kind: 'chat', role: 'assistant', content: 'Stopped.' });
    }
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
    const stoppedForScreenshotChoice = stoppingForScreenshotChoiceChatId === chat.id
      && event.error === 'Stopped by user.';
    stoppingForScreenshotChoiceChatId = undefined;
    if (!stoppedForScreenshotChoice) {
      chat.transcript.push({ kind: 'chat', role: 'assistant', content: event.error });
    }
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

focusLockButton.addEventListener('click', () => {
  void toggleFocusLock();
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

messageList.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const focusButton = target.closest<HTMLButtonElement>('[data-focus-tab-and-retry]');
  if (focusButton) {
    void focusTabAndRetryScreenshot(focusButton.dataset.focusTabAndRetry || '');
    return;
  }

  const skipButton = target.closest<HTMLButtonElement>('[data-skip-screenshot-and-retry]');
  if (skipButton) {
    void skipScreenshotAndRetry(skipButton.dataset.skipScreenshotAndRetry || '');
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

  const requestTabId = chat.focusTabId ?? (await getCurrentBrowserTab()).id;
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

  await runChatRequest(chat, requestTabId);
}

async function runChatRequest(chat: ChatSession, requestTabId: number): Promise<void> {
  const result = await browser.runtime.sendMessage({
    type: AI_AGENT_MESSAGE,
    action: 'chat',
    messages: getChatHistory(chat),
    targetTabId: requestTabId,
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

async function focusTabAndRetryScreenshot(chatId: string): Promise<void> {
  const chat = getChatById(chatId);
  if (!chat || isRunning || chat.focusTabId === undefined) {
    return;
  }

  try {
    const tab = await browser.tabs.get(chat.focusTabId);
    if (!tab.id || tab.windowId === undefined) {
      throw new Error('The Focus Lock tab is no longer available.');
    }

    await browser.windows.update(tab.windowId, { focused: true });
    await browser.tabs.update(tab.id, { active: true });

    if (!prepareChatForRetry(chat)) {
      return;
    }

    await runChatRequest(chat, tab.id);
  } catch (error) {
    markPendingAssistantDone(chat);
    isRunning = false;
    runningChatId = undefined;
    setComposerState();
    chat.transcript.push({ kind: 'chat', role: 'assistant', content: toErrorMessage(error) });
    touchChat(chat);
    renderAll();
    void saveSessions();
  }
}

async function skipScreenshotAndRetry(chatId: string): Promise<void> {
  const chat = getChatById(chatId);
  if (!chat || isRunning) {
    return;
  }

  try {
    const requestTabId = chat.focusTabId ?? (await getCurrentBrowserTab()).id;
    if (!prepareChatForRetry(chat)) {
      return;
    }

    chat.transcript.push({
      kind: 'chat',
      role: 'user',
      content:
        'Continue without using inspect_screen or screenshots. Use other available browser tools such as get_page_context, search_page_text, scrolling, clicking by elementId, typing by elementId, and navigation.',
    });
    touchChat(chat);
    renderAll();
    void saveSessions();

    await runChatRequest(chat, requestTabId);
  } catch (error) {
    markPendingAssistantDone(chat);
    isRunning = false;
    runningChatId = undefined;
    setComposerState();
    chat.transcript.push({ kind: 'chat', role: 'assistant', content: toErrorMessage(error) });
    touchChat(chat);
    renderAll();
    void saveSessions();
  }
}

function prepareChatForRetry(chat: ChatSession): boolean {
  const lastUserIndex = chat.transcript.findLastIndex(
    (item) => item.kind === 'chat' && item.role === 'user',
  );
  if (lastUserIndex === -1) {
    return false;
  }

  chat.transcript = chat.transcript.slice(0, lastUserIndex + 1);
  activeChatId = chat.id;
  isRunning = true;
  runningChatId = chat.id;
  touchChat(chat);
  setComposerState();
  renderAll();
  void saveSessions();

  return true;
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
      focusTabId: typeof chat.focusTabId === 'number' ? chat.focusTabId : undefined,
      focusTabTitle: typeof chat.focusTabTitle === 'string' ? chat.focusTabTitle : undefined,
      focusTabUrl: typeof chat.focusTabUrl === 'string' ? chat.focusTabUrl : undefined,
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
  focusLockButton.disabled = isRunning;
  actionButton.textContent = isRunning ? 'Stop' : 'Send';
  actionButton.classList.toggle('stop', isRunning);
  renderFocusLock();
}

function renderAll(): void {
  renderTabs();
  renderHistory();
  renderFocusLock();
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
  historyToggle.setAttribute('aria-label', isHistoryOpen ? 'Close history' : 'Open history');
  historyCount.textContent = `${chats.length} ${chats.length === 1 ? 'thread' : 'threads'}`;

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
    const modeText = chat?.focusTabId
      ? `Locked to ${focusTabLabel(chat)}`
      : 'Ready on current page';
    messageList.innerHTML = `
      <div class="empty-state">
        <p class="empty-kicker">${escapeHtml(modeText)}</p>
        <h1>Ask for browser work in plain language.</h1>
        <p>The assistant can inspect page context, navigate, scroll, click, type, and report back as it works.</p>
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
    const activeChat = getActiveChat();
    const showFocusRetry = activeChat && isScreenshotFocusError(item);
    return `
      <article class="tool-message">
        <p class="tool-line">
          <span>${escapeHtml(item.name)}</span>
          <code class="${item.error ? 'tool-error' : ''}">${escapeHtml(payload)}</code>
        </p>
        ${showFocusRetry ? `
          <div class="tool-actions">
            <button
              class="tool-action"
              type="button"
              data-focus-tab-and-retry="${escapeHtml(activeChat.id)}"
              ${isRunning ? 'disabled' : ''}
            >Switch to tab and retry screenshot</button>
            <button
              class="tool-action secondary"
              type="button"
              data-skip-screenshot-and-retry="${escapeHtml(activeChat.id)}"
              ${isRunning ? 'disabled' : ''}
            >Skip screenshot</button>
          </div>
        ` : ''}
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
  const firstUserMessage = chat.transcript.find(
    (item): item is ChatItem => item.kind === 'chat' && item.role === 'user',
  );

  return firstUserMessage ? titleFromPrompt(firstUserMessage.content) : chat.title || UNTITLED_CHAT;
}

async function toggleFocusLock(): Promise<void> {
  const chat = getActiveChat();
  if (!chat || isRunning) {
    return;
  }

  if (chat.focusTabId !== undefined) {
    chat.focusTabId = undefined;
    chat.focusTabTitle = undefined;
    chat.focusTabUrl = undefined;
  } else {
    const tab = await getCurrentBrowserTab();
    chat.focusTabId = tab.id;
    chat.focusTabTitle = tab.title || '';
    chat.focusTabUrl = tab.url || '';
  }

  touchChat(chat);
  renderAll();
  void saveSessions();
}

async function getCurrentBrowserTab(): Promise<Browser.tabs.Tab & { id: number }> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id) {
    throw new Error('No current browser tab is available.');
  }

  return tab as Browser.tabs.Tab & { id: number };
}

function renderFocusLock(): void {
  const chat = getActiveChat();
  const isLocked = chat?.focusTabId !== undefined;
  focusLockButton.classList.toggle('active', isLocked);
  focusLockButton.setAttribute('aria-pressed', isLocked ? 'true' : 'false');
  focusLockButton.textContent = isLocked ? 'Unlock Page' : 'Focus Lock';
  focusLockButton.title = isLocked
    ? `Locked to ${focusTabLabel(chat)}. Click to use the current page instead.`
    : 'Lock this chat to the current tab so navigation and actions stay in that tab.';
}

function focusTabLabel(chat: ChatSession): string {
  return chat.focusTabTitle || chat.focusTabUrl || 'selected tab';
}

function isScreenshotFocusError(item: ToolItem): boolean {
  return item.name === 'inspect_screen'
    && item.error === 'Screen inspection requires the Focus Lock tab to be visible. Select the locked tab and try again.';
}

function titleFromPrompt(message: string): string {
  const title = message
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .join(' ');

  return title || message.trim().slice(0, 40) || UNTITLED_CHAT;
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

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === 'string' ? error : 'Unknown error';
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
