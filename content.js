(() => {
if (globalThis.__geminiMemoryInjectorInitialized) {
  return;
}

globalThis.__geminiMemoryInjectorInitialized = true;

const MEMORY_START_MARKER = "<GeminiMemoryInjector>";
const MEMORY_END_MARKER = "</GeminiMemoryInjector>";
const DISTILL_REQUEST_START_MARKER = "<GeminiMemoryDistillRequest>";
const DISTILL_REQUEST_END_MARKER = "</GeminiMemoryDistillRequest>";
const ORB_ID = "gemini-memory-orb";
const ORB_PANEL_ID = "gemini-memory-orb-panel";
const USER_MESSAGE_LABEL = "我的本轮消息：";
const INPUT_SELECTORS = [
  "textarea",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[role='textbox']",
  ".ql-editor"
];
const MESSAGE_SELECTORS = [
  "user-query",
  "model-response",
  "[data-message-author-role]",
  "[data-testid*='conversation-turn' i]",
  "[data-testid*='message' i]",
  "[class*='query-text' i]",
  "[class*='user-query' i]",
  "[class*='model-response' i]",
  "[class*='response-content' i]",
  "message-content"
];
const CAPTURE_EXCLUDED_SELECTORS = [
  "nav",
  "aside",
  "header",
  "footer",
  "button",
  "input",
  "textarea",
  "select",
  "menu",
  "[role='navigation']",
  "[role='menu']",
  "[role='menubar']",
  "[role='button']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  ".ql-editor",
  "mat-sidenav",
  "[class*='sidenav' i]",
  "[class*='side-nav' i]",
  "[class*='sidebar' i]",
  "[class*='drawer' i]",
  "[class*='conversation-list' i]",
  "[class*='recent' i]"
];
const CAPTURE_NOISE_LINES = new Set([
  "Gemini 记忆",
  "选择要注入到 Gemini 的本地记忆。",
  "记忆库",
  "保存当前页",
  "发送前自动前置核心记忆",
  "每轮发送时自动插入已选择记忆。",
  "包含完整原文",
  "只在追细节时开启，平时建议关闭。",
  "隐藏已注入记忆块",
  "发送后尽量只显示你的本体消息。",
  "注入到输入框",
  "所有笔记本",
  "最近",
  "问问 Gemini",
  "Flash"
]);

let cachedState = {
  memories: [],
  settings: DEFAULT_SETTINGS
};
let pendingDistill = null;
let autoSaveDistillTimer = 0;
let orbCollapsed = false;
let orbCollapseTimer = 0;

loadState()
  .then((state) => {
    cachedState = state;
    renderGeminiMemoryOrb();
  })
  .catch((error) => {
    console.warn("Gemini Memory Injector: failed to load state", error);
  });

loadPendingDistill()
  .then((pending) => {
    pendingDistill = pending;
    return reconcilePendingDistillState();
  })
  .catch((error) => {
    console.warn("Gemini Memory Injector: failed to load pending distill", error);
  });

try {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes.memories) {
      cachedState.memories = Array.isArray(changes.memories.newValue)
        ? changes.memories.newValue.map(normalizeMemory)
        : [];
      renderGeminiMemoryOrb();
      reconcilePendingDistillState().catch((error) => {
        console.debug("Gemini Memory Injector: skipped pending reconcile", error);
      });
    }

    if (changes.settings) {
      cachedState.settings = {
        ...DEFAULT_SETTINGS,
        ...(changes.settings.newValue || {})
      };
      renderGeminiMemoryOrb();
    }

    if (changes.pendingDistill) {
      pendingDistill = changes.pendingDistill.newValue || null;
      reconcilePendingDistillState().catch((error) => {
        console.debug("Gemini Memory Injector: skipped pending reconcile", error);
      });
      scheduleAutoSaveDistilledMemory();
    }
  });
} catch (error) {
  console.debug("Gemini Memory Injector: storage listener unavailable", error);
}

function isVisible(element) {
  const style = window.getComputedStyle(element);
  const rect = element.getBoundingClientRect();

  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    rect.width > 40 &&
    rect.height > 16
  );
}

function isEditable(element) {
  if (!element || !isVisible(element)) {
    return false;
  }

  if (element.matches("textarea")) {
    return !element.disabled && !element.readOnly;
  }

  return (
    element.isContentEditable ||
    element.getAttribute("contenteditable") === "plaintext-only" ||
    element.getAttribute("role") === "textbox"
  );
}

function findEditor() {
  const active = document.activeElement;
  if (isEditable(active)) {
    return active;
  }

  const candidates = Array.from(
    new Set(INPUT_SELECTORS.flatMap((selector) => Array.from(document.querySelectorAll(selector))))
  ).filter(isEditable);

  candidates.sort((a, b) => {
    const aRect = a.getBoundingClientRect();
    const bRect = b.getBoundingClientRect();
    return bRect.bottom - aRect.bottom || bRect.width * bRect.height - aRect.width * aRect.height;
  });

  return candidates[0] || null;
}

function getEditorText(editor) {
  if (editor.matches("textarea")) {
    return editor.value;
  }

  return editor.innerText || editor.textContent || "";
}

function dispatchTextInput(editor, inputType = "insertText") {
  editor.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      inputType
    })
  );
}

function setTextareaValue(textarea, value) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value"
  );

  descriptor?.set ? descriptor.set.call(textarea, value) : (textarea.value = value);
  dispatchTextInput(textarea);
}

function replaceContentEditableText(editor, value) {
  editor.focus();

  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(editor);
  selection.removeAllRanges();
  selection.addRange(range);

  const inserted = document.execCommand("insertText", false, value);

  if (!inserted) {
    editor.textContent = value;
  }

  selection.removeAllRanges();
  dispatchTextInput(editor);
}

function insertTextAtCursor(editor, text) {
  editor.focus();

  if (editor.matches("textarea")) {
    const start = editor.selectionStart ?? editor.value.length;
    const end = editor.selectionEnd ?? editor.value.length;
    const nextValue = `${editor.value.slice(0, start)}${text}${editor.value.slice(end)}`;
    setTextareaValue(editor, nextValue);
    const nextPosition = start + text.length;
    editor.setSelectionRange(nextPosition, nextPosition);
    return true;
  }

  const inserted = document.execCommand("insertText", false, text);
  if (!inserted) {
    replaceContentEditableText(editor, `${getEditorText(editor)}${text}`);
  }

  dispatchTextInput(editor);
  return true;
}

function replaceEditorText(editor, text) {
  if (editor.matches("textarea")) {
    setTextareaValue(editor, text);
    editor.focus();
    editor.setSelectionRange(text.length, text.length);
    return true;
  }

  replaceContentEditableText(editor, text);
  return true;
}

function hasInjectionMarker(text) {
  return text.includes(MEMORY_START_MARKER);
}

function injectPayload(payload, mode = "insert") {
  const editor = findEditor();
  if (!editor) {
    return { ok: false, error: "没有找到 Gemini 输入框。请先点击输入框后再试。" };
  }

  if (!payload.trim()) {
    return {
      ok: false,
      error: "选中的记忆没有可注入内容。请开启「包含完整原文」，或先到管理页补一段核心记忆。"
    };
  }

  if (mode === "prepend") {
    const currentText = getEditorText(editor);
    if (!currentText.trim()) {
      return { ok: true, skipped: true };
    }

    if (hasInjectionMarker(currentText)) {
      return { ok: true, skipped: true };
    }

    replaceEditorText(editor, `${payload}${currentText}`);
    return { ok: true };
  }

  insertTextAtCursor(editor, payload);
  return { ok: true };
}

async function injectSelectedMemories(mode = "insert") {
  const { memories, settings } = await loadState();
  const selected = getSelectedMemories(memories, settings);
  const payload = buildMemoryPayload(selected, settings);
  return injectPayload(payload, mode);
}

function injectCachedSelectedMemories(mode = "insert") {
  const selected = getSelectedMemories(cachedState.memories, cachedState.settings);
  const payload = buildMemoryPayload(selected, cachedState.settings);
  return injectPayload(payload, mode);
}

function isLikelySendButton(target) {
  const button = target?.closest?.("button");
  if (!button || !isVisible(button)) {
    return false;
  }

  const label = [
    button.getAttribute("aria-label"),
    button.getAttribute("title"),
    button.textContent
  ]
    .filter(Boolean)
    .join(" ");

  return /send|submit|发送|提交/i.test(label);
}

function maybeAutoPrepend() {
  if (cachedState.settings.pluginEnabled === false) {
    return;
  }

  if (!cachedState.settings.autoPrepend) {
    return;
  }

  injectCachedSelectedMemories("prepend");
}

function getCurrentConversationTitle() {
  const title = document.title.replace(/\s*-\s*Gemini\s*$/i, "").trim();
  if (title && title.toLowerCase() !== "gemini") {
    return title;
  }

  const activeLinks = Array.from(document.querySelectorAll("a[aria-current='page'], [aria-selected='true']"));
  const activeTitle = activeLinks
    .map((element) => cleanupCapturedText(element.innerText || element.textContent || ""))
    .find((text) => text.length > 1 && text.length < 120);

  return activeTitle || "当前 Gemini 对话";
}

function cleanupCapturedText(text) {
  const stripped = stripInjectedMemory(text || "");
  const lines = stripped
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .filter((line) => !CAPTURE_NOISE_LINES.has(line))
    .filter((line) => !/^(\+|⋮|更多|复制|分享|喜欢|不喜欢|重新生成)$/.test(line))
    .filter((line) => !/^https?:\/\/\S+$/.test(line));

  const deduped = [];
  for (const line of lines) {
    if (deduped[deduped.length - 1] !== line) {
      deduped.push(line);
    }
  }

  return deduped.join("\n").replace(/\n{4,}/g, "\n\n\n").trim();
}

function stripInjectedMemory(text) {
  const visibleMessage = extractVisibleUserMessage(text);
  if (visibleMessage !== null) {
    return visibleMessage;
  }

  return text
    .replace(/<GeminiMemoryInjector>[\s\S]*?<\/GeminiMemoryInjector>/g, "")
    .replace(/<GeminiMemoryDistillRequest>[\s\S]*?<\/GeminiMemoryDistillRequest>/g, "")
    .replace(new RegExp(USER_MESSAGE_LABEL, "g"), "")
    .replace(/我的本轮消息[:：]/g, "")
    .trim();
}

function isCaptureExcludedElement(element) {
  return Boolean(element.closest?.(CAPTURE_EXCLUDED_SELECTORS.join(",")));
}

function getElementRole(element) {
  const hint = [
    element.tagName,
    element.className,
    element.id,
    element.getAttribute("data-message-author-role"),
    element.getAttribute("aria-label"),
    element.closest?.("user-query")?.tagName,
    element.closest?.("model-response")?.tagName,
    element.closest?.("[data-message-author-role]")?.getAttribute("data-message-author-role")
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (/user|query|human|用户|你/.test(hint)) {
    return "用户";
  }

  if (/model|response|assistant|gemini|回答/.test(hint)) {
    return "Gemini";
  }

  return "消息";
}

function addCandidateElement(candidates, element) {
  if (!isVisible(element) || isCaptureExcludedElement(element)) {
    return;
  }

  const text = cleanupCapturedText(element.innerText || element.textContent || "");
  if (text.length < 2) {
    return;
  }

  if (candidates.some((candidate) => candidate.element.contains(element))) {
    return;
  }

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (element.contains(candidates[index].element)) {
      candidates.splice(index, 1);
    }
  }

  candidates.push({
    element,
    role: getElementRole(element),
    text
  });
}

function sortByDocumentOrder(items) {
  return items.sort((left, right) => {
    if (left.element === right.element) {
      return 0;
    }

    const position = left.element.compareDocumentPosition(right.element);
    return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
}

function mergeCapturedMessages(messages) {
  const merged = [];

  for (const message of messages) {
    const previous = merged[merged.length - 1];
    if (previous && previous.role === message.role && previous.text === message.text) {
      continue;
    }

    if (previous && previous.text.includes(message.text)) {
      continue;
    }

    merged.push(message);
  }

  return merged;
}

function captureMessagesFromDom() {
  const candidates = [];

  for (const selector of MESSAGE_SELECTORS) {
    for (const element of document.querySelectorAll(selector)) {
      addCandidateElement(candidates, element);
    }
  }

  const messages = mergeCapturedMessages(sortByDocumentOrder(candidates));
  const usefulMessages = messages.filter((message) => {
    const text = message.text;
    return text.length > 1 && !/^Gemini\s*$/i.test(text);
  });

  if (usefulMessages.length < 2) {
    return null;
  }

  const body = usefulMessages
    .map((message, index) => `### ${index + 1}. ${message.role}\n${message.text}`)
    .join("\n\n");

  return {
    method: "message-dom",
    messageCount: usefulMessages.length,
    body
  };
}

function captureMainAreaFallback() {
  const root =
    document.querySelector("[role='main']") ||
    document.querySelector("main") ||
    document.body;
  const clone = root.cloneNode(true);

  for (const element of clone.querySelectorAll(CAPTURE_EXCLUDED_SELECTORS.join(","))) {
    element.remove();
  }

  const body = cleanupCapturedText(clone.innerText || clone.textContent || "");

  return {
    method: "main-area-fallback",
    messageCount: 0,
    body
  };
}

function captureConversationText() {
  const captured = captureMessagesFromDom() || captureMainAreaFallback();
  const title = getCurrentConversationTitle();

  return {
    ...captured,
    text: [
      `# Gemini 当前对话捕获`,
      "",
      `- 对话标题：${title}`,
      `- 捕获时间：${new Date().toISOString()}`,
      `- 页面地址：${location.href}`,
      `- 捕获方式：${captured.method}`,
      captured.messageCount ? `- 消息块数量：${captured.messageCount}` : "",
      "",
      "## 对话内容",
      "",
      captured.body
    ]
      .filter((line) => line !== "")
      .join("\n")
  };
}

function isInsideEditor(element) {
  return Boolean(
    element.closest?.(
      "textarea, [contenteditable='true'], [contenteditable='plaintext-only'], [role='textbox'], .ql-editor"
    )
  );
}

function extractVisibleUserMessage(text) {
  if (!text.includes(MEMORY_START_MARKER) || !text.includes(MEMORY_END_MARKER)) {
    return null;
  }

  const endIndex = text.indexOf(MEMORY_END_MARKER);
  const labels = [USER_MESSAGE_LABEL, "我的本轮消息：", "我的本轮消息:"];
  const matched = labels
    .map((label) => ({
      label,
      index: text.indexOf(label, endIndex)
    }))
    .filter((item) => item.index !== -1)
    .sort((left, right) => left.index - right.index)[0];

  if (!matched) {
    return null;
  }

  return text.slice(matched.index + matched.label.length).trimStart();
}

function hasChildWithCompleteInjectionBlock(element) {
  return Array.from(element.children).some((child) => {
    const childText = child.innerText || child.textContent || "";
    return extractVisibleUserMessage(childText) !== null;
  });
}

function createHiddenMemoryBadge() {
  const badge = document.createElement("div");
  badge.textContent = "已隐藏注入的长期记忆";
  badge.style.cssText = [
    "display:inline-flex",
    "align-items:center",
    "max-width:max-content",
    "margin:0 0 8px",
    "padding:2px 8px",
    "border-radius:999px",
    "background:rgba(95,99,104,.14)",
    "color:inherit",
    "font-size:12px",
    "line-height:1.6",
    "opacity:.72"
  ].join(";");
  return badge;
}

function hideInjectedMemoryBlocks() {
  const candidates = Array.from(
    document.querySelectorAll("article, div, p, span, user-query, message-content")
  );

  for (const element of candidates) {
    if (element.dataset.geminiMemoryHidden === "true" || isInsideEditor(element)) {
      continue;
    }

    const text = element.innerText || element.textContent || "";
    if (!text.includes(MEMORY_START_MARKER) || hasChildWithCompleteInjectionBlock(element)) {
      continue;
    }

    const visibleMessage = extractVisibleUserMessage(text);
    if (visibleMessage === null) {
      continue;
    }

    const message = document.createElement("div");
    message.textContent = visibleMessage.trim() || "（本轮消息为空）";

    element.dataset.geminiMemoryHidden = "true";
    element.replaceChildren(createHiddenMemoryBadge(), message);
  }

  hideDistillRequestBlocks();
}

function hideDistillRequestBlocks() {
  const candidates = Array.from(
    document.querySelectorAll("article, div, p, span, user-query, message-content")
  );

  for (const element of candidates) {
    if (element.dataset.geminiDistillHidden === "true" || isInsideEditor(element)) {
      continue;
    }

    const text = element.innerText || element.textContent || "";
    if (
      !text.includes(DISTILL_REQUEST_START_MARKER) ||
      !text.includes(DISTILL_REQUEST_END_MARKER)
    ) {
      continue;
    }

    const childHasCompleteBlock = Array.from(element.children).some((child) => {
      const childText = child.innerText || child.textContent || "";
      return (
        childText.includes(DISTILL_REQUEST_START_MARKER) &&
        childText.includes(DISTILL_REQUEST_END_MARKER)
      );
    });
    if (childHasCompleteBlock) {
      continue;
    }

    const badge = createHiddenMemoryBadge();
    badge.textContent = "已隐藏长期记忆概括请求";
    const message = document.createElement("div");
    message.textContent = "概括完成后，插件会自动保存为本地记忆。";

    element.dataset.geminiDistillHidden = "true";
    element.replaceChildren(badge, message);
  }
}

let hideObserverTimer = 0;
function scheduleHideInjectedMemoryBlocks() {
  window.clearTimeout(hideObserverTimer);
  hideObserverTimer = window.setTimeout(hideInjectedMemoryBlocks, 120);
}

function showMemoryToast(message) {
  const toast = document.createElement("div");
  toast.textContent = message;
  toast.style.cssText = [
    "position:fixed",
    "right:18px",
    "bottom:18px",
    "z-index:2147483647",
    "max-width:320px",
    "padding:10px 12px",
    "border-radius:8px",
    "background:#1f6feb",
    "color:#fff",
    "font:13px/1.45 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    "box-shadow:0 8px 24px rgba(0,0,0,.28)"
  ].join(";");
  document.documentElement.append(toast);
  window.setTimeout(() => toast.remove(), 5200);
}

function findLatestDistilledOutput() {
  const selectors = [
    "model-response",
    "[class*='model-response' i]",
    "[class*='response-content' i]",
    "message-content",
    "[data-message-author-role='model']",
    "[data-message-author-role='assistant']",
    "article",
    "div"
  ];
  const candidates = [];

  for (const selector of selectors) {
    for (const element of document.querySelectorAll(selector)) {
      if (!isVisible(element) || isInsideEditor(element)) {
        continue;
      }

      const text = element.innerText || element.textContent || "";
      if (
        !text.includes(DISTILL_CORE_START) ||
        !text.includes(DISTILL_COMPACT_START) ||
        !text.includes(DISTILL_END)
      ) {
        continue;
      }

      if (text.includes("你是一个长期记忆整理器")) {
        continue;
      }

      const distilled = parseDistilledMemory(text);
      if (distilled) {
        candidates.push({ element, distilled, length: text.length });
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  const ordered = sortByDocumentOrder(candidates);
  const latest = ordered.at(-1);
  const nestedCandidates = ordered.filter((candidate) => latest.element.contains(candidate.element));
  return nestedCandidates.sort((left, right) => left.length - right.length)[0]?.distilled || latest.distilled;
}

async function autoSaveDistilledMemory() {
  if (!pendingDistill) {
    return;
  }

  const distilled = findLatestDistilledOutput();
  if (!distilled) {
    return;
  }

  const currentPending = pendingDistill;
  pendingDistill = null;

  try {
    const state = await loadState();
    const nextState = upsertDistilledMemory(state, currentPending, distilled);
    await saveState(nextState);
    await clearPendingDistill();
    cachedState = {
      memories: nextState.memories,
      settings: nextState.settings
    };
    showMemoryToast(`已保存概括记忆：${nextState.memory.title}`);
  } catch (error) {
    pendingDistill = currentPending;
    console.warn("Gemini Memory Injector: failed to save distilled memory", error);
  }
}

function scheduleAutoSaveDistilledMemory() {
  window.clearTimeout(autoSaveDistillTimer);
  autoSaveDistillTimer = window.setTimeout(autoSaveDistilledMemory, 700);
}

async function reconcilePendingDistillState() {
  if (!pendingDistill) {
    return;
  }

  if (
    isPendingDistillSatisfied(cachedState.memories, pendingDistill) ||
    isPendingDistillExpired(pendingDistill)
  ) {
    pendingDistill = null;
    await clearPendingDistill();
  }
}

function ensureGeminiMemoryOrb() {
  let orb = document.getElementById(ORB_ID);
  let panel = document.getElementById(ORB_PANEL_ID);

  if (!orb) {
    orb = document.createElement("button");
    orb.id = ORB_ID;
    orb.type = "button";
    orb.addEventListener("click", () => {
      togglePluginEnabled().catch((error) => {
        console.debug("Gemini Memory Injector: toggle skipped", error);
      });
    });
    orb.addEventListener("mouseenter", expandGeminiMemoryOrb);
    orb.addEventListener("mouseleave", scheduleGeminiMemoryOrbCollapse);
    document.documentElement.append(orb);
  }

  if (!panel) {
    panel = document.createElement("div");
    panel.id = ORB_PANEL_ID;
    document.documentElement.append(panel);
  }

  renderGeminiMemoryOrb();
  scheduleGeminiMemoryOrbCollapse();
}

function scheduleGeminiMemoryOrbCollapse() {
  window.clearTimeout(orbCollapseTimer);
  orbCollapseTimer = window.setTimeout(() => {
    orbCollapsed = true;
    renderGeminiMemoryOrb();
  }, 10000);
}

function expandGeminiMemoryOrb() {
  window.clearTimeout(orbCollapseTimer);
  orbCollapsed = false;
  renderGeminiMemoryOrb();
  const panel = document.getElementById(ORB_PANEL_ID);
  if (panel) {
    panel.style.opacity = "1";
    panel.style.transform = "translateY(0)";
  }
}

function getEnabledMemoryCount() {
  return getSelectedMemories(cachedState.memories, cachedState.settings).length;
}

function buildCatMarkup(enabled, collapsed) {
  if (collapsed) {
    return `
      <svg class="gm-cat-svg gm-cat-peek" viewBox="0 0 48 48" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
        <circle class="gm-peek-eye" cx="18" cy="24" r="3.2" fill="#8FC7FF"/>
        <circle class="gm-peek-eye" cx="30" cy="24" r="3.2" fill="#8FC7FF"/>
      </svg>
    `;
  }

  if (!enabled) {
    return `
      <svg class="gm-cat-svg gm-cat-paused" viewBox="0 0 48 48" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
        <circle cx="24" cy="26" r="18" fill="#9DA3AE" stroke="white" stroke-width="1.5"/>
        <path d="M10 16L14 8C14.5 7 16 7 16.5 8L20 14" stroke="#9DA3AE" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M38 16L34 8C33.5 7 32 7 31.5 8L28 14" stroke="#9DA3AE" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M15 25C15 25 16 27 18 27C20 27 21 25 21 25" stroke="#374151" stroke-width="2" stroke-linecap="round"/>
        <path d="M27 25C27 25 28 27 30 27C32 27 33 25 33 25" stroke="#374151" stroke-width="2" stroke-linecap="round"/>
        <circle cx="24" cy="28" r="1" fill="#374151"/>
        <path d="M24 28L23 29.5M24 28L25 29.5" stroke="#374151" stroke-width="1.2" stroke-linecap="round"/>
      </svg>
    `;
  }

  return `
    <svg class="gm-cat-svg gm-cat-active" viewBox="0 0 48 48" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
      <circle cx="24" cy="26" r="18" fill="#1A73E8" stroke="white" stroke-width="1.5"/>
      <path d="M10 16L14 8C14.5 7 16 7 16.5 8L20 14" stroke="#1A73E8" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M38 16L34 8C33.5 7 32 7 31.5 8L28 14" stroke="#1A73E8" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="18" cy="24" r="2.5" fill="#041E49"/>
      <circle cx="30" cy="24" r="2.5" fill="#041E49"/>
      <path d="M24 28L23 29.5C22.5 30.2 21.5 30.2 21 29.5" stroke="#041E49" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M24 28L25 29.5C25.5 30.2 26.5 30.2 27 29.5" stroke="#041E49" stroke-width="1.5" stroke-linecap="round"/>
      <circle cx="24" cy="28" r="1" fill="#041E49"/>
      <path d="M24 12C30 12 36 16 38 22" stroke="#4285F4" stroke-width="2" stroke-linecap="round" opacity="0.3"/>
    </svg>
  `;
}

function ensureCatStyle() {
  const styleId = "gemini-memory-cat-style";
  if (document.getElementById(styleId)) {
    return;
  }

  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `
    #${ORB_ID}:hover {
      opacity: 1 !important;
      transform: translateX(-2px);
    }
    #${ORB_ID} .gm-cat-svg {
      display: block;
      height: 48px;
      width: 48px;
      filter: drop-shadow(0 12px 18px rgba(0,0,0,.28));
    }
    #${ORB_ID} .gm-cat-paused {
      filter: drop-shadow(0 10px 16px rgba(0,0,0,.24));
    }
    #${ORB_ID} .gm-cat-peek {
      filter: drop-shadow(0 0 10px rgba(143,199,255,.75));
    }
    #${ORB_ID} .gm-peek-eye {
      filter: drop-shadow(0 0 5px rgba(143,199,255,.95));
    }
    #${ORB_ID}[data-collapsed="true"] {
      transform: translateX(0);
    }
  `;
  document.documentElement.append(style);
}

function renderGeminiMemoryOrb() {
  const orb = document.getElementById(ORB_ID);
  const panel = document.getElementById(ORB_PANEL_ID);
  if (!orb || !panel) {
    return;
  }

  ensureCatStyle();
  const enabled = cachedState.settings.pluginEnabled !== false;
  const selectedCount = getEnabledMemoryCount();
  orb.innerHTML = buildCatMarkup(enabled, orbCollapsed);
  orb.title = enabled ? "Gemini 记忆已开启，点击暂停" : "Gemini 记忆已暂停，点击开启";
  orb.setAttribute("aria-label", orb.title);
  orb.dataset.enabled = String(enabled);
  orb.dataset.collapsed = String(orbCollapsed);
  orb.style.cssText = [
    "position:fixed",
    `right:${orbCollapsed ? "-10px" : "18px"}`,
    "top:76px",
    "z-index:2147483646",
    "width:48px",
    "height:48px",
    "border-radius:999px",
    "border:0",
    "background:transparent",
    "color:inherit",
    "padding:0",
    "overflow:visible",
    "cursor:pointer",
    "display:block",
    `opacity:${orbCollapsed ? ".58" : ".94"}`,
    "transition:right .24s cubic-bezier(.2,.8,.2,1), opacity .18s ease, transform .18s ease"
  ].join(";");

  panel.textContent = enabled
    ? `记忆已开启 · 已选 ${selectedCount} 段`
    : "记忆已暂停";
  panel.style.cssText = [
    "position:fixed",
    "right:74px",
    "top:82px",
    "z-index:2147483645",
    "max-width:220px",
    "padding:7px 10px",
    "border-radius:8px",
    "background:rgba(32,33,36,.92)",
    "color:#fff",
    "font:12px/1.35 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    "box-shadow:0 8px 22px rgba(0,0,0,.22)",
    "pointer-events:none",
    "opacity:0",
    "transform:translateY(-2px)",
    "transition:opacity .15s ease, transform .15s ease"
  ].join(";");

  orb.onmouseenter = expandGeminiMemoryOrb;
  orb.onmouseleave = () => {
    panel.style.opacity = "0";
    panel.style.transform = "translateY(-2px)";
    scheduleGeminiMemoryOrbCollapse();
  };
}

async function togglePluginEnabled() {
  const nextEnabled = cachedState.settings.pluginEnabled === false;
  const currentState = await loadState();
  const nextState = {
    memories: currentState.memories,
    settings: {
      ...currentState.settings,
      pluginEnabled: nextEnabled
    }
  };

  cachedState = nextState;
  await saveState(nextState);
  orbCollapsed = false;
  renderGeminiMemoryOrb();
  scheduleGeminiMemoryOrbCollapse();
  showMemoryToast(nextEnabled ? "Gemini 记忆已开启" : "Gemini 记忆已暂停");
}

document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (!isEditable(event.target)) {
      return;
    }

    maybeAutoPrepend();
  },
  true
);

document.addEventListener(
  "click",
  (event) => {
    if (isLikelySendButton(event.target)) {
      maybeAutoPrepend();
    }
  },
  true
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "injectMemories") {
    const payload = buildMemoryPayload(message.memories || [], message.settings || DEFAULT_SETTINGS);
    sendResponse(injectPayload(payload, "insert"));
    return false;
  }

  if (message?.type === "injectSelectedMemories") {
    injectSelectedMemories("insert").then(sendResponse);
    return true;
  }

  if (message?.type === "captureConversation") {
    const captured = captureConversationText();
    sendResponse({
      ok: true,
      text: captured.text,
      method: captured.method,
      messageCount: captured.messageCount
    });
    return false;
  }

  if (message?.type === "replaceInputText") {
    const editor = findEditor();
    if (!editor) {
      sendResponse({
        ok: false,
        error: "没有找到 Gemini 输入框。请先点击输入框后再试。"
      });
      return false;
    }

    replaceEditorText(editor, message.text || "");
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

const hideObserver = new MutationObserver(() => {
  scheduleHideInjectedMemoryBlocks();
  scheduleAutoSaveDistilledMemory();
});
hideObserver.observe(document.documentElement, {
  childList: true,
  subtree: true,
  characterData: true
});
scheduleHideInjectedMemoryBlocks();
scheduleAutoSaveDistilledMemory();
ensureGeminiMemoryOrb();
})();
