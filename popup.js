const memoryList = document.querySelector("#memoryList");
const emptyState = document.querySelector("#emptyState");
const capturePage = document.querySelector("#capturePage");
const openOptions = document.querySelector("#openOptions");
const autoPrepend = document.querySelector("#autoPrepend");
const includeFullText = document.querySelector("#includeFullText");
const statusLine = document.querySelector("#status");

let state = {
  memories: [],
  settings: DEFAULT_SETTINGS
};
let pendingDistill = null;

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.style.color = isError ? "#ffb4ab" : "";
}

function describeMemory(memory) {
  const coreCount = memory.core.trim().length;
  const detailCount = memory.full.trim().length;

  if (detailCount > 0) {
    return `核心 ${coreCount} 字 · 详细 ${detailCount} 字`;
  }

  return `核心 ${coreCount} 字`;
}

function render() {
  const selectedIds = new Set(state.settings.selectedMemoryIds || []);
  memoryList.textContent = "";

  state.memories.forEach((memory) => {
    const label = document.createElement("label");
    label.className = "memory-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedIds.has(memory.id);
    checkbox.addEventListener("change", async () => {
      const nextSelectedIds = new Set(state.settings.selectedMemoryIds || []);

      if (checkbox.checked) {
        nextSelectedIds.add(memory.id);
      } else {
        nextSelectedIds.delete(memory.id);
      }

      state.settings.selectedMemoryIds = Array.from(nextSelectedIds);
      await saveState(state);
      render();
    });

    const content = document.createElement("span");
    const title = document.createElement("span");
    title.className = "memory-title";
    title.textContent = memory.title;

    const meta = document.createElement("span");
    meta.className = "memory-meta";
    meta.textContent = describeMemory(memory);

    content.append(title, meta);
    label.append(checkbox, content);
    memoryList.append(label);
  });

  emptyState.hidden = state.memories.length > 0;
  autoPrepend.checked = state.settings.autoPrepend === true;
  includeFullText.checked = state.settings.includeFullText === true;
  capturePage.textContent = "概括当前页";
}

async function sendToActiveTab(message) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id) {
    throw new Error("没有找到当前标签页。");
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["shared.js", "content.js"]
    });

    return chrome.tabs.sendMessage(tab.id, message);
  }
}

function findExistingMemoryByTitle(title) {
  return state.memories.find((memory) => memory.title === title) || null;
}

async function captureCurrentPageForDistill() {
  try {
    const confirmed = window.confirm(
      "如果这是长对话，请先把 Gemini 当前对话往上滚动到最早消息，让历史内容加载出来。现在继续概括吗？"
    );
    if (!confirmed) {
      setStatus("已取消。先滚动加载历史消息，再点「概括当前页」。");
      return;
    }

    const response = await sendToActiveTab({ type: "captureConversation" });

    if (!response?.ok || !response.text?.trim()) {
      setStatus(response?.error || "没有捕获到可概括的对话文本。", true);
      return;
    }

    const defaultTitle = "aa";
    const title = window.prompt("这段记忆叫什么？同名会直接覆盖更新。", defaultTitle) || defaultTitle;
    const existingMemory = findExistingMemoryByTitle(title);
    const nextPendingDistill = {
      id: createId(),
      title,
      targetMemoryId: existingMemory?.id || null,
      sourceText: response.text,
      createdAt: new Date().toISOString()
    };
    const prompt = buildDistillPrompt({
      title,
      sourceText: response.text,
      existingCore: existingMemory?.core || ""
    });

    await savePendingDistill(nextPendingDistill);
    pendingDistill = nextPendingDistill;

    const injectResponse = await sendToActiveTab({
      type: "replaceInputText",
      text: prompt
    });

    if (injectResponse?.ok) {
      setStatus("已生成概括请求。请发送它，输出完成后会自动保存为记忆。");
    } else {
      setStatus(injectResponse?.error || "无法把概括请求放入输入框。", true);
    }

    render();
  } catch {
    setStatus("概括失败：请先打开 Gemini 对话页。", true);
  }
}

async function reconcilePendingState() {
  if (!pendingDistill) {
    return;
  }

  if (
    isPendingDistillSatisfied(state.memories, pendingDistill) ||
    isPendingDistillExpired(pendingDistill)
  ) {
    await clearPendingDistill();
    pendingDistill = null;
  }
}

async function initialize() {
  state = await loadState();
  pendingDistill = await loadPendingDistill();
  await reconcilePendingState();
  render();
}

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local") {
    return;
  }

  if (changes.memories || changes.settings) {
    state = await loadState();
  }

  if (changes.pendingDistill) {
    pendingDistill = changes.pendingDistill.newValue || null;
  }

  await reconcilePendingState();
  render();
});

capturePage.addEventListener("click", captureCurrentPageForDistill);
openOptions.addEventListener("click", () => chrome.runtime.openOptionsPage());

autoPrepend.addEventListener("change", async () => {
  state.settings.autoPrepend = autoPrepend.checked;
  await saveState(state);
  render();
  setStatus(autoPrepend.checked ? "已开启自动前置。" : "已关闭自动前置。");
});

includeFullText.addEventListener("change", async () => {
  state.settings.includeFullText = includeFullText.checked;
  await saveState(state);
  render();
  setStatus(includeFullText.checked ? "注入时会包含详细记忆。" : "注入时只包含核心记忆。");
});

initialize().catch((error) => {
  setStatus(`初始化失败：${error.message}`, true);
});
