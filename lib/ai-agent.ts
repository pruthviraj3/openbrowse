import { OpenRouter, callModel, tool } from '@openrouter/agent';
import { z } from 'zod';
import {
  AI_AGENT_PORT,
  AI_AGENT_MESSAGE,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_SYSTEM_PROMPT,
  type AgentChatRequest,
  type AgentChatResult,
  type AgentEvent,
  type AgentFailure,
  type AgentGetStateRequest,
  type AgentRequest,
  type AgentResult,
  type AgentSettings,
  type AgentState,
  type ChatMessage,
  type ReasoningEffort,
} from '@/lib/agent-protocol';

export {
  AI_AGENT_PORT,
  AI_AGENT_MESSAGE,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_SYSTEM_PROMPT,
  type AgentChatRequest,
  type AgentChatResult,
  type AgentEvent,
  type AgentFailure,
  type AgentGetStateRequest,
  type AgentRequest,
  type AgentResult,
  type AgentSettings,
  type AgentState,
  type ChatMessage,
  type ReasoningEffort,
} from '@/lib/agent-protocol';

type VisiblePageInfo = {
  title: string;
  url: string;
  description: string;
  navLinks: Array<{
    text: string;
    href: string;
    ariaLabel: string;
  }>;
  interactiveElements: Array<{
    elementId: string;
    role: string;
    tagName: string;
    label: string;
    text: string;
    placeholder: string;
    href: string;
    inputType: string;
    disabled: boolean;
    inViewport: boolean;
    rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
  }>;
};

type PageTextSearchResult = {
  query: string;
  title: string;
  url: string;
  ok: boolean;
  error: string;
  totalMatches: number;
  returnedMatches: number;
  textLength: number;
  truncated: boolean;
  matches: Array<{
    matchNumber: number;
    index: number;
    before: string;
    match: string;
    after: string;
  }>;
};

const VISION_MODEL = 'google/gemini-3.1-flash-lite';
export const OPENROUTER_API_KEY = import.meta.env.OPENROUTER_API_KEY?.trim() || '';
let toolExecutionQueue = Promise.resolve();

function runToolSequentially<T>(work: () => Promise<T>): Promise<T> {
  const run = toolExecutionQueue.then(work, work);
  toolExecutionQueue = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Stopped by user.', 'AbortError');
  }
}

async function runBrowserTool<T>(
  name: string,
  onEvent: ((event: AgentEvent) => void) | undefined,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    throwIfAborted(signal);
    return await work();
  } catch (error) {
    const errorMessage = toErrorMessage(error);
    onEvent?.({ type: 'agent:tool-error', name, error: errorMessage });
    throw error;
  }
}

function createGetPageContextTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'get_page_context',
    description:
      'Get lightweight text context and action targets for the active browser tab: current URL, page title, meta description, visible nav/header links, and interactiveElements with stable elementIds for clicking or typing. Use this before click_element or type_into_element.',
    inputSchema: z.object({}),
    outputSchema: z.object({
      title: z.string(),
      url: z.string(),
      description: z.string(),
      navLinks: z.array(
        z.object({
          text: z.string(),
          href: z.string(),
          ariaLabel: z.string(),
        }),
      ),
      interactiveElements: z.array(
        z.object({
          elementId: z.string(),
          role: z.string(),
          tagName: z.string(),
          label: z.string(),
          text: z.string(),
          placeholder: z.string(),
          href: z.string(),
          inputType: z.string(),
          disabled: z.boolean(),
          inViewport: z.boolean(),
          rect: z.object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          }),
        }),
      ),
    }),
    execute: () =>
      runToolSequentially(() =>
        runBrowserTool('get_page_context', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'get_page_context', input: {} });

          const tab = await getActiveTab();
          await waitForTabReady(tab.id);
          throwIfAborted(signal);
          await delay(500);
          throwIfAborted(signal);

          const [pageInfo] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: collectVisiblePageInfo,
          });
          const result = requireScriptResult(pageInfo, 'get_page_context');

          onEvent?.({ type: 'agent:tool-result', name: 'get_page_context', result });
          return result;
        }),
      ),
  });
}

function createSearchPageTextTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'search_page_text',
    description:
      'Search the active page readable text for a word or phrase, similar to browser find. This extracts visible DOM text, ignores scripts/styles, and returns all match counts plus snippets around returned matches. Use this when the user asks where a term appears, how many times it appears, or to find specific content on the current page.',
    inputSchema: z.object({
      query: z.string().describe('Word or phrase to find in the active page text.'),
      caseSensitive: z.boolean().optional().describe('Whether matching should be case-sensitive. Defaults to false.'),
      maxMatches: z.number().int().min(1).max(200).optional().describe('Maximum snippets to return. Defaults to 80.'),
      contextChars: z.number().int().min(20).max(300).optional().describe('Characters of context before and after each match. Defaults to 80.'),
    }),
    outputSchema: z.object({
      query: z.string(),
      title: z.string(),
      url: z.string(),
      ok: z.boolean(),
      error: z.string(),
      totalMatches: z.number(),
      returnedMatches: z.number(),
      textLength: z.number(),
      truncated: z.boolean(),
      matches: z.array(
        z.object({
          matchNumber: z.number(),
          index: z.number(),
          before: z.string(),
          match: z.string(),
          after: z.string(),
        }),
      ),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('search_page_text', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'search_page_text', input });

          const tab = await getActiveTab();
          await waitForTabReady(tab.id);
          throwIfAborted(signal);

          const [result] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: searchPageTextInBrowser,
            args: [input],
          });
          const scriptResult = requireScriptResult(result, 'search_page_text');

          onEvent?.({ type: 'agent:tool-result', name: 'search_page_text', result: scriptResult });
          return scriptResult;
        }),
      ),
  });
}

function createAskScreenQuestionTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'ask_screen_question',
    description:
      'Ask a focused visual question about the active tab screenshot, such as whether a button exists, what is visible on screen, or where an element appears. This uses a separate vision model and returns a concise answer plus minimal extra context.',
    inputSchema: z.object({
      question: z.string().describe('Specific visual question to answer from the current screen.'),
    }),
    outputSchema: z.object({
      answer: z.string(),
      extraContext: z.string(),
      model: z.string(),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('ask_screen_question', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'ask_screen_question', input });

          const tab = await getActiveTab();
          await waitForTabReady(tab.id);
          throwIfAborted(signal);
          await delay(500);
          throwIfAborted(signal);

          const screenshotDataUrl = await browser.tabs.captureVisibleTab(tab.windowId, {
            format: 'jpeg',
            quality: 55,
          });
          const result = await askVisionModel(input.question, screenshotDataUrl, signal);

          onEvent?.({ type: 'agent:tool-result', name: 'ask_screen_question', result });
          return result;
        }),
      ),
  });
}

function createNavigateBrowserTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'navigate_browser',
    description:
      'Navigate the active browser tab to a new web page. Only pass the destination URL, such as "https://google.com" or "google.com"; the tool will normalize it and update the active tab.',
    inputSchema: z.object({
      url: z.string().describe('Destination URL for the active browser tab.'),
    }),
    outputSchema: z.object({
      navigated: z.boolean(),
      url: z.string(),
      reason: z.string(),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('navigate_browser', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'navigate_browser', input });

          const tab = await getActiveTab();
          const url = normalizeBrowserUrl(input.url);
          await browser.tabs.update(tab.id, { url });

          const result = {
            navigated: true,
            url,
            reason: 'Active tab navigation started.',
          };

          onEvent?.({ type: 'agent:tool-result', name: 'navigate_browser', result });
          return result;
        }),
      ),
  });
}

function createScrollPageTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'scroll_page',
    description:
      'Scroll the active page viewport. Use this when content or a target element may be above, below, or sideways off-screen. After scrolling, call get_page_context or ask_screen_question again to see the new visible state.',
    inputSchema: z.object({
      direction: z.enum(['up', 'down', 'left', 'right', 'top', 'bottom']).describe('Scroll direction.'),
      amount: z
        .enum(['small', 'medium', 'large', 'page'])
        .optional()
        .describe('How far to scroll for directional scrolling. Defaults to medium.'),
    }),
    outputSchema: z.object({
      scrolled: z.boolean(),
      before: z.object({ x: z.number(), y: z.number() }),
      after: z.object({ x: z.number(), y: z.number() }),
      reason: z.string(),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('scroll_page', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'scroll_page', input });

          const tab = await getActiveTab();
          const [result] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: scrollPageInBrowser,
            args: [input],
          });
          const scriptResult = requireScriptResult(result, 'scroll_page');

          await delay(250);
          onEvent?.({ type: 'agent:tool-result', name: 'scroll_page', result: scriptResult });
          return scriptResult;
        }),
      ),
  });
}

function createClickElementTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'click_element',
    description:
      'Click an interactive element on the active page. Use an elementId from get_page_context.interactiveElements. If you do not know the elementId, call get_page_context first. The tool scrolls the element into view before clicking.',
    inputSchema: z.object({
      elementId: z.string().describe('Stable elementId returned by get_page_context.'),
    }),
    outputSchema: z.object({
      clicked: z.boolean(),
      elementId: z.string(),
      label: z.string(),
      tagName: z.string(),
      reason: z.string(),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('click_element', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'click_element', input });

          const tab = await getActiveTab();
          const [result] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: clickElementInBrowser,
            args: [input.elementId],
          });
          const scriptResult = requireScriptResult(result, 'click_element');

          await delay(300);
          onEvent?.({ type: 'agent:tool-result', name: 'click_element', result: scriptResult });
          return scriptResult;
        }),
      ),
  });
}

function createTypeIntoElementTool(onEvent?: (event: AgentEvent) => void, signal?: AbortSignal) {
  return tool({
    name: 'type_into_element',
    description:
      'Type text into an input, textarea, select, or contenteditable element on the active page. Use an elementId from get_page_context.interactiveElements. Defaults to replacing existing text. Set submitWithEnter only when the user asked to submit/search or pressing Enter is clearly desired.',
    inputSchema: z.object({
      elementId: z.string().describe('Stable elementId returned by get_page_context.'),
      text: z.string().describe('Text to enter. Use only user-provided or visible page information.'),
      mode: z.enum(['replace', 'append']).optional().describe('Whether to replace or append text. Defaults to replace.'),
      submitWithEnter: z.boolean().optional().describe('Press Enter after typing. Defaults to false.'),
    }),
    outputSchema: z.object({
      typed: z.boolean(),
      elementId: z.string(),
      label: z.string(),
      tagName: z.string(),
      value: z.string(),
      reason: z.string(),
    }),
    execute: (input) =>
      runToolSequentially(() =>
        runBrowserTool('type_into_element', onEvent, signal, async () => {
          onEvent?.({ type: 'agent:tool-call', name: 'type_into_element', input });

          const tab = await getActiveTab();
          const [result] = await browser.scripting.executeScript({
            target: { tabId: tab.id },
            func: typeIntoElementInBrowser,
            args: [input],
          });
          const scriptResult = requireScriptResult(result, 'type_into_element');

          await delay(250);
          onEvent?.({ type: 'agent:tool-result', name: 'type_into_element', result: scriptResult });
          return scriptResult;
        }),
      ),
  });
}

async function getActiveTab(): Promise<Browser.tabs.Tab & { id: number; windowId: number }> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id || tab.windowId === undefined) {
    throw new Error('No active browser tab is available.');
  }

  if (tab.url?.startsWith('chrome://') || tab.url?.startsWith('chrome-extension://')) {
    throw new Error('This tool cannot inspect or edit restricted browser pages.');
  }

  return tab as Browser.tabs.Tab & { id: number; windowId: number };
}

function requireScriptResult<T>(result: { result?: T } | undefined, toolName: string): T {
  if (!result || result.result === undefined) {
    throw new Error(`${toolName} did not return a browser script result.`);
  }

  return result.result;
}

function collectVisiblePageInfo(): VisiblePageInfo {
  const idAttribute = 'data-browser-ai-id';
  const getText = (element: Element | null | undefined) =>
    element?.textContent?.replace(/\s+/g, ' ').trim() || '';
  const isVisible = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      Number(style.opacity || '1') > 0
    );
  };
  const getOrCreateElementId = (element: HTMLElement, index: number) => {
    const current = element.getAttribute(idAttribute);
    if (current) {
      return current;
    }

    const next = `el-${Date.now().toString(36)}-${index.toString(36)}`;
    element.setAttribute(idAttribute, next);
    return next;
  };
  const getLabel = (element: HTMLElement) => {
    const labelledBy = element.getAttribute('aria-labelledby');
    const labelledByText = labelledBy
      ?.split(/\s+/)
      .map((id) => getText(document.getElementById(id)))
      .filter(Boolean)
      .join(' ');
    const explicitLabel =
      element.id && getText(document.querySelector(`label[for="${CSS.escape(element.id)}"]`));
    const wrappedLabel = getText(element.closest('label'));

    return (
      element.getAttribute('aria-label') ||
      labelledByText ||
      explicitLabel ||
      wrappedLabel ||
      element.getAttribute('placeholder') ||
      element.getAttribute('title') ||
      ('value' in element && typeof element.value === 'string' ? element.value : '') ||
      getText(element)
    ).trim();
  };
  const description =
    document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content?.trim() ||
    document.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.content?.trim() ||
    '';
  const navScope = document.querySelector('nav') || document.querySelector('header') || document;
  const navLinks = [...navScope.querySelectorAll<HTMLAnchorElement>('a[href]')]
    .filter((link) => {
      const rect = link.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })
    .slice(0, 20)
    .map((link) => ({
      text: link.textContent?.replace(/\s+/g, ' ').trim() || '',
      href: link.href,
      ariaLabel: link.getAttribute('aria-label') || '',
    }));
  const interactiveSelector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[contenteditable="true"]',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  const seen = new Set<HTMLElement>();
  const interactiveElements = [...document.querySelectorAll<HTMLElement>(interactiveSelector)]
    .filter((element) => {
      if (seen.has(element) || !isVisible(element)) {
        return false;
      }

      seen.add(element);
      return true;
    })
    .slice(0, 60)
    .map((element, index) => {
      const rect = element.getBoundingClientRect();
      return {
        elementId: getOrCreateElementId(element, index),
        role: element.getAttribute('role') || element.tagName.toLowerCase(),
        tagName: element.tagName.toLowerCase(),
        label: getLabel(element).slice(0, 140),
        text: getText(element).slice(0, 140),
        placeholder: element.getAttribute('placeholder') || '',
        href: element instanceof HTMLAnchorElement ? element.href : '',
        inputType: element instanceof HTMLInputElement ? element.type : '',
        disabled:
          'disabled' in element && typeof element.disabled === 'boolean' ? element.disabled : false,
        inViewport:
          rect.bottom >= 0 &&
          rect.right >= 0 &&
          rect.top <= window.innerHeight &&
          rect.left <= window.innerWidth,
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
      };
    });

  return {
    title: document.title || '',
    url: location.href,
    description,
    navLinks,
    interactiveElements,
  };
}

function searchPageTextInBrowser(input: {
  query: string;
  caseSensitive?: boolean;
  maxMatches?: number;
  contextChars?: number;
}): PageTextSearchResult {
  const collectReadablePageText = () => {
    const ignoredTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS']);
    const textParts: string[] = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        const text = node.textContent?.replace(/\s+/g, ' ').trim();

        if (!parent || !text || ignoredTags.has(parent.tagName)) {
          return NodeFilter.FILTER_REJECT;
        }

        if (parent.closest('script, style, noscript, template, svg, canvas')) {
          return NodeFilter.FILTER_REJECT;
        }

        const style = getComputedStyle(parent);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.contentVisibility === 'hidden' ||
          Number(style.opacity || '1') === 0
        ) {
          return NodeFilter.FILTER_REJECT;
        }

        return NodeFilter.FILTER_ACCEPT;
      },
    });

    while (walker.nextNode()) {
      const text = walker.currentNode.textContent?.replace(/\s+/g, ' ').trim();
      if (text) {
        textParts.push(text);
      }
    }

    return textParts.join(' ').replace(/\s+/g, ' ').trim();
  };
  const query = input.query.trim();
  const maxMatches = Math.min(Math.max(input.maxMatches || 80, 1), 200);
  const contextChars = Math.min(Math.max(input.contextChars || 80, 20), 300);

  if (!query) {
    return {
      query,
      title: document.title || '',
      url: location.href,
      ok: false,
      error: 'Search query is empty.',
      totalMatches: 0,
      returnedMatches: 0,
      textLength: 0,
      truncated: false,
      matches: [],
    };
  }

  const text = collectReadablePageText();
  const haystack = input.caseSensitive ? text : text.toLowerCase();
  const needle = input.caseSensitive ? query : query.toLowerCase();
  const matches: PageTextSearchResult['matches'] = [];
  let totalMatches = 0;
  let index = haystack.indexOf(needle);

  while (index !== -1) {
    totalMatches += 1;

    if (matches.length < maxMatches) {
      const beforeStart = Math.max(0, index - contextChars);
      const afterEnd = Math.min(text.length, index + query.length + contextChars);
      matches.push({
        matchNumber: totalMatches,
        index,
        before: text.slice(beforeStart, index).trim(),
        match: text.slice(index, index + query.length),
        after: text.slice(index + query.length, afterEnd).trim(),
      });
    }

    index = haystack.indexOf(needle, index + needle.length);
  }

  return {
    query,
    title: document.title || '',
    url: location.href,
    ok: true,
    error: '',
    totalMatches,
    returnedMatches: matches.length,
    textLength: text.length,
    truncated: totalMatches > matches.length,
    matches,
  };
}

function scrollPageInBrowser(input: {
  direction: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom';
  amount?: 'small' | 'medium' | 'large' | 'page';
}) {
  const before = { x: window.scrollX, y: window.scrollY };
  const distances = {
    small: Math.round(window.innerHeight * 0.25),
    medium: Math.round(window.innerHeight * 0.55),
    large: Math.round(window.innerHeight * 0.85),
    page: Math.round(window.innerHeight),
  };
  const distance = distances[input.amount || 'medium'];

  if (input.direction === 'top') {
    window.scrollTo({ top: 0, behavior: 'auto' });
  } else if (input.direction === 'bottom') {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
  } else {
    const delta = {
      up: { top: -distance, left: 0 },
      down: { top: distance, left: 0 },
      left: { top: 0, left: -distance },
      right: { top: 0, left: distance },
    }[input.direction];

    window.scrollBy({ ...delta, behavior: 'auto' });
  }

  return {
    scrolled: true,
    before,
    after: { x: window.scrollX, y: window.scrollY },
    reason: 'Scroll requested.',
  };
}

function clickElementInBrowser(elementId: string) {
  const element = document.querySelector<HTMLElement>(`[data-browser-ai-id="${CSS.escape(elementId)}"]`);
  if (!element) {
    return {
      clicked: false,
      elementId,
      label: '',
      tagName: '',
      reason: 'No element found for elementId. Call get_page_context again and use a current elementId.',
    };
  }

  const label =
    element.getAttribute('aria-label') ||
    element.getAttribute('title') ||
    element.textContent?.replace(/\s+/g, ' ').trim() ||
    '';

  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
  element.focus({ preventScroll: true });
  element.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
  element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
  element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
  element.click();

  return {
    clicked: true,
    elementId,
    label,
    tagName: element.tagName.toLowerCase(),
    reason: 'Element clicked.',
  };
}

function typeIntoElementInBrowser(input: {
  elementId: string;
  text: string;
  mode?: 'replace' | 'append';
  submitWithEnter?: boolean;
}) {
  const element = document.querySelector<HTMLElement>(`[data-browser-ai-id="${CSS.escape(input.elementId)}"]`);
  if (!element) {
    return {
      typed: false,
      elementId: input.elementId,
      label: '',
      tagName: '',
      value: '',
      reason: 'No element found for elementId. Call get_page_context again and use a current elementId.',
    };
  }

  const label =
    element.getAttribute('aria-label') ||
    element.getAttribute('placeholder') ||
    element.getAttribute('title') ||
    element.textContent?.replace(/\s+/g, ' ').trim() ||
    '';
  const mode = input.mode || 'replace';
  const currentValue =
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? element.value
      : element instanceof HTMLSelectElement
        ? element.value
        : element.isContentEditable
          ? element.textContent || ''
          : '';
  const nextValue = mode === 'append' ? `${currentValue}${input.text}` : input.text;

  const setNativeValue = (target: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const prototype = Object.getPrototypeOf(target) as HTMLInputElement | HTMLTextAreaElement;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    descriptor?.set?.call(target, value);
  };

  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
  element.focus({ preventScroll: true });

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    setNativeValue(element, nextValue);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: input.text }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (element instanceof HTMLSelectElement) {
    const option = [...element.options].find(
      (candidate) =>
        candidate.value === input.text ||
        candidate.textContent?.replace(/\s+/g, ' ').trim().toLowerCase() === input.text.toLowerCase(),
    );

    if (!option) {
      return {
        typed: false,
        elementId: input.elementId,
        label,
        tagName: element.tagName.toLowerCase(),
        value: element.value,
        reason: 'No matching select option found for provided text.',
      };
    }

    element.value = option.value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (element.isContentEditable) {
    element.textContent = nextValue;
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: input.text }));
  } else {
    return {
      typed: false,
      elementId: input.elementId,
      label,
      tagName: element.tagName.toLowerCase(),
      value: currentValue,
      reason: 'Element is not text-editable. Use click_element for buttons and links.',
    };
  }

  if (input.submitWithEnter) {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
  }

  return {
    typed: true,
    elementId: input.elementId,
    label,
    tagName: element.tagName.toLowerCase(),
    value: nextValue,
    reason: input.submitWithEnter ? 'Text entered and Enter pressed.' : 'Text entered.',
  };
}

function normalizeBrowserUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error('A destination URL is required.');
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

async function waitForTabReady(tabId: number): Promise<void> {
  const tab = await browser.tabs.get(tabId);
  if (tab.status === 'complete') {
    return;
  }

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      browser.tabs.onUpdated.removeListener(listener);
      resolve();
    }, 5_000);

    const listener = (updatedTabId: number, changeInfo: { status?: string }) => {
      if (updatedTabId !== tabId || changeInfo.status !== 'complete') {
        return;
      }

      clearTimeout(timeout);
      browser.tabs.onUpdated.removeListener(listener);
      resolve();
    };

    browser.tabs.onUpdated.addListener(listener);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === 'string' ? error : 'Unknown error';
}

async function askVisionModel(question: string, screenshotDataUrl: string, signal?: AbortSignal): Promise<{
  answer: string;
  extraContext: string;
  model: string;
}> {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: VISION_MODEL,
      temperature: 0.1,
      max_tokens: 300,
      messages: [
        {
          role: 'system',
          content:
            'Answer the user question from the screenshot. Be concise. Include only minimal extra context if it helps the agent act correctly.',
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Question: ${question}\n\nReturn JSON with keys answer and extraContext.`,
            },
            {
              type: 'image_url',
              image_url: {
                url: screenshotDataUrl,
              },
            },
          ],
        },
      ],
      response_format: {
        type: 'json_object',
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Vision model request failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json() as {
    choices?: Array<{
      message?: {
        content?: string | null;
      };
    }>;
  };
  const content = data.choices?.[0]?.message?.content || '{}';

  try {
    const parsed = JSON.parse(content) as Partial<{ answer: string; extraContext: string }>;
    return {
      answer: parsed.answer || 'No visual answer returned.',
      extraContext: parsed.extraContext || '',
      model: VISION_MODEL,
    };
  } catch {
    return {
      answer: content,
      extraContext: '',
      model: VISION_MODEL,
    };
  }
}

export async function runChatCompletion(options: {
  model?: string;
  systemPrompt?: string;
  messages: ChatMessage[];
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}): Promise<AgentChatResult> {
  if (!OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY is not configured.');
  }

  const model = options.model || DEFAULT_OPENROUTER_MODEL;
  const systemPrompt = options.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;
  const openRouter = new OpenRouter({
    apiKey: OPENROUTER_API_KEY,
    appTitle: 'Browser AI',
    appCategories: 'chat,chrome-extension',
    hooks: {
      beforeRequest: (_context, request) => {
        const headers = new Headers(request.headers);
        headers.delete('x-openrouter-callmodel');

        return new Request(request, { headers });
      },
    },
  });

  const transcript = options.messages
    .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content}`)
    .join('\n\n');

  const getPageContextTool = createGetPageContextTool(options.onEvent, options.signal);
  const searchPageTextTool = createSearchPageTextTool(options.onEvent, options.signal);
  const askScreenQuestionTool = createAskScreenQuestionTool(options.onEvent, options.signal);
  const navigateBrowserTool = createNavigateBrowserTool(options.onEvent, options.signal);
  const scrollPageTool = createScrollPageTool(options.onEvent, options.signal);
  const clickElementTool = createClickElementTool(options.onEvent, options.signal);
  const typeIntoElementTool = createTypeIntoElementTool(options.onEvent, options.signal);
  let reply = '';

  const result = callModel(
    openRouter,
    {
      model,
      input: `${systemPrompt}\n\nConversation so far:\n${transcript}`,
      tools: [
        getPageContextTool,
        searchPageTextTool,
        askScreenQuestionTool,
        navigateBrowserTool,
        scrollPageTool,
        clickElementTool,
        typeIntoElementTool,
      ] as const,
      parallelToolCalls: false,
      temperature: 0.4,
      maxOutputTokens: 2_500,
      reasoning: {
        enabled: true,
        effort: 'low',
      },
    },
    {
      timeoutMs: 90_000,
      signal: options.signal,
    },
  );

  options.onEvent?.({ type: 'agent:start', model });

  await Promise.all([
    (async () => {
      for await (const delta of result.getTextStream()) {
        if (!delta) {
          continue;
        }

        reply += delta;
        options.onEvent?.({ type: 'agent:model-delta', content: delta });
      }
    })(),
    (async () => {
      for await (const delta of result.getReasoningStream()) {
        if (!delta) {
          continue;
        }

        options.onEvent?.({ type: 'agent:reasoning-delta', content: delta });
      }
    })(),
  ]);

  return {
    ok: true,
    model,
    reply: reply.trim() || 'No response returned.',
  };
}

export function isAgentRequest(message: unknown): message is AgentRequest {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const candidate = message as Record<string, unknown>;

  return candidate.type === AI_AGENT_MESSAGE && typeof candidate.action === 'string';
}
