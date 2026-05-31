const DEFAULT_SETTINGS = {
  pluginEnabled: true,
  selectedMemoryIds: [],
  includeFullText: false,
  autoPrepend: false
};

const DISTILL_CORE_START = "===CORE_MEMORY===";
const DISTILL_COMPACT_START = "===COMPACT_MEMORY===";
const DISTILL_END = "===END===";
const PENDING_DISTILL_MAX_AGE_MS = 20 * 60 * 1000;

function createId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `memory-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeMemory(memory) {
  const now = new Date().toISOString();

  return {
    id: memory.id || createId(),
    title: (memory.title || "未命名记忆").trim(),
    core: memory.core || "",
    full: memory.full || "",
    createdAt: memory.createdAt || now,
    updatedAt: memory.updatedAt || now
  };
}

function getDefaultState() {
  return {
    memories: [],
    settings: { ...DEFAULT_SETTINGS }
  };
}

function isExtensionContextInvalidated(error) {
  const message = String(error?.message || error || "");
  return message.includes("Extension context invalidated") || message.includes("context invalidated");
}

function handleExtensionContextError(error, fallbackValue) {
  if (isExtensionContextInvalidated(error)) {
    console.debug("Gemini Memory Injector: extension context was refreshed; reload the page to reconnect.");
    return fallbackValue;
  }

  throw error;
}

function getChromeLastError() {
  try {
    return chrome.runtime?.lastError || null;
  } catch (error) {
    return error;
  }
}

function storageGet(defaultValues, fallbackValue) {
  return new Promise((resolve, reject) => {
    try {
      chrome.storage.local.get(defaultValues, (data) => {
        const error = getChromeLastError();
        if (error) {
          if (isExtensionContextInvalidated(error)) {
            resolve(fallbackValue);
            return;
          }

          reject(new Error(error.message));
          return;
        }

        resolve(data);
      });
    } catch (error) {
      if (isExtensionContextInvalidated(error)) {
        resolve(fallbackValue);
        return;
      }

      reject(error);
    }
  });
}

function storageSet(values) {
  return new Promise((resolve, reject) => {
    try {
      chrome.storage.local.set(values, () => {
        const error = getChromeLastError();
        if (error) {
          if (isExtensionContextInvalidated(error)) {
            resolve();
            return;
          }

          reject(new Error(error.message));
          return;
        }

        resolve();
      });
    } catch (error) {
      if (isExtensionContextInvalidated(error)) {
        resolve();
        return;
      }

      reject(error);
    }
  });
}

function storageRemove(key) {
  return new Promise((resolve, reject) => {
    try {
      chrome.storage.local.remove(key, () => {
        const error = getChromeLastError();
        if (error) {
          if (isExtensionContextInvalidated(error)) {
            resolve();
            return;
          }

          reject(new Error(error.message));
          return;
        }

        resolve();
      });
    } catch (error) {
      if (isExtensionContextInvalidated(error)) {
        resolve();
        return;
      }

      reject(error);
    }
  });
}

async function loadState() {
  const data = await storageGet(
    {
      memories: [],
      settings: DEFAULT_SETTINGS
    },
    getDefaultState()
  );

  const memories = Array.isArray(data.memories)
    ? data.memories.map(normalizeMemory)
    : [];

  return {
    memories,
    settings: {
      ...DEFAULT_SETTINGS,
      ...(data.settings || {})
    }
  };
}

async function saveState(nextState) {
  await storageSet({
    memories: nextState.memories.map(normalizeMemory),
    settings: {
      ...DEFAULT_SETTINGS,
      ...(nextState.settings || {})
    }
  });
}

async function loadPendingDistill() {
  const data = await storageGet({ pendingDistill: null }, { pendingDistill: null });

  return data.pendingDistill || null;
}

async function savePendingDistill(pendingDistill) {
  await storageSet({ pendingDistill });
}

async function clearPendingDistill() {
  await storageRemove("pendingDistill");
}

function getSelectedMemories(memories, settings) {
  const selectedIds = new Set(settings.selectedMemoryIds || []);
  return memories.filter((memory) => selectedIds.has(memory.id));
}

function buildMemoryPayload(memories, settings = DEFAULT_SETTINGS) {
  const includeDetails = settings.includeFullText === true;

  const memoryBlocks = memories.reduce((blocks, memory) => {
    const sections = [`## ${blocks.length + 1}. ${memory.title}`];

    if (memory.core.trim()) {
      sections.push(`### 核心记忆\n${memory.core.trim()}`);
    }

    if (includeDetails && memory.full.trim()) {
      sections.push(`### 详细记忆\n${memory.full.trim()}`);
    }

    if (sections.length > 1) {
      blocks.push(sections.join("\n\n"));
    }

    return blocks;
  }, []);

  if (memoryBlocks.length === 0) {
    return "";
  }

  return [
    "<GeminiMemoryInjector>",
    "以下是我主动选择注入的长期记忆。请把它当作本轮对话开始前已经存在的共同背景；回答时保持其中的人物关系、事实、语气、约定和细节一致。",
    "只回答「我的本轮消息」。不要复述这段记忆，不要提到 GeminiMemoryInjector、注入、检索、日志审计、目标检索成功、系统提示或隐藏记忆块。",
    "",
    memoryBlocks.join("\n\n---\n\n"),
    "</GeminiMemoryInjector>",
    "",
    "我的本轮消息：",
    ""
  ].join("\n");
}

function explainEmptyMemorySelection(memories, settings = DEFAULT_SETTINGS) {
  if (!Array.isArray(memories) || memories.length === 0) {
    return "先选择至少一段记忆。";
  }

  const hasCore = memories.some((memory) => memory.core.trim());
  const hasDetails = memories.some((memory) => memory.full.trim());

  if (!hasCore && hasDetails && settings.includeFullText !== true) {
    return "选中的记忆只有详细记忆，没有核心记忆。请开启「包含详细记忆」，或先到管理页补一段核心记忆。";
  }

  return "选中的记忆没有可注入内容。请到管理页填写核心记忆或详细记忆。";
}

function buildDistillPrompt({ title, sourceText, existingCore = "" }) {
  return [
    "<GeminiMemoryDistillRequest>",
    "你是一个长期记忆整理器。请把下面这段 Gemini 当前对话捕获内容整理成适合以后长期注入的记忆。",
    "",
    "目标：",
    "1. 用户说过/问过的话尽量保留原句，尤其是称呼、短句、情绪、判断、关键问题和明确要求。",
    "2. Gemini 的长回答不要大段复制，只概括为结论、事实、推理结果、建议、约定和重要上下文。",
    "3. 建立人物/账号/别名映射，例如同一个人可能有简称、账号名、昵称或截图里的名字。",
    "4. 去掉网页 UI 噪音、按钮文字、左侧最近对话、重复内容、注入标记和无意义页面文本。",
    "5. 不要编造。不能确定的地方写「不确定」。",
    "6. 输出要能让以后同一个 Gemini 对话继续理解这段记忆的关系、语气、事实和细节。",
    "",
    "请严格使用这个格式输出，不要加额外解释：",
    "",
    DISTILL_CORE_START,
    "用 300-1200 个中文字符写核心记忆。包括：用户身份/称呼、重要人物和别名、稳定事实、关系状态、语气风格、必须记住的约定。",
    "",
    DISTILL_COMPACT_START,
    "# 详细记忆",
    "",
    "## 人物与别名",
    "- ...",
    "",
    "## 用户原话与 Gemini 回应摘要",
    "1. 用户原话：尽量保留原句或贴近原句",
    "   Gemini 摘要：只写回答的结论、分析结果、建议或约定",
    "",
    "## 关键事实与约定",
    "- ...",
    "",
    "## 未确定但重要的线索",
    "- ...",
    "",
    DISTILL_END,
    "",
    "记忆名称：",
    title,
    "",
    "当前已有核心记忆：",
    "```",
    existingCore.trim() || "无",
    "```",
    "",
    "当前对话捕获内容：",
    "```",
    sourceText.trim(),
    "```",
    "</GeminiMemoryDistillRequest>"
  ].join("\n");
}

function readMarkedSection(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  if (start === -1) {
    return "";
  }

  const contentStart = start + startMarker.length;
  const end = text.indexOf(endMarker, contentStart);
  if (end === -1) {
    return "";
  }

  return text.slice(contentStart, end).trim();
}

function parseDistilledMemory(text) {
  const core = readMarkedSection(text, DISTILL_CORE_START, DISTILL_COMPACT_START);
  const full = readMarkedSection(text, DISTILL_COMPACT_START, DISTILL_END);

  if (!core || !full) {
    return null;
  }

  return { core, full };
}

function upsertDistilledMemory(state, pendingDistill, distilled) {
  const now = new Date().toISOString();
  const title = (pendingDistill.title || "aa").trim();
  const memories = [...state.memories];
  const existingIndex = memories.findIndex((memory) =>
    memory.id === pendingDistill.targetMemoryId || memory.title === title
  );

  let memory;
  if (existingIndex >= 0) {
    memory = normalizeMemory({
      ...memories[existingIndex],
      title,
      core: distilled.core,
      full: distilled.full,
      updatedAt: now
    });
    memories[existingIndex] = memory;
  } else {
    memory = normalizeMemory({
      id: pendingDistill.targetMemoryId || createId(),
      title,
      core: distilled.core,
      full: distilled.full,
      createdAt: now,
      updatedAt: now
    });
    memories.unshift(memory);
  }

  const selectedMemoryIds = new Set(state.settings.selectedMemoryIds || []);
  selectedMemoryIds.add(memory.id);

  return {
    memories,
    settings: {
      ...state.settings,
      selectedMemoryIds: Array.from(selectedMemoryIds)
    },
    memory
  };
}

function findPendingDistillMemory(memories, pendingDistill) {
  if (!pendingDistill) {
    return null;
  }

  return (
    memories.find((memory) => memory.id === pendingDistill.targetMemoryId) ||
    memories.find((memory) => memory.title === pendingDistill.title) ||
    null
  );
}

function isPendingDistillSatisfied(memories, pendingDistill) {
  const memory = findPendingDistillMemory(memories, pendingDistill);
  if (!memory || !memory.core.trim() || !memory.full.trim()) {
    return false;
  }

  const memoryUpdatedAt = Date.parse(memory.updatedAt || "");
  const pendingCreatedAt = Date.parse(pendingDistill.createdAt || "");

  if (Number.isNaN(memoryUpdatedAt) || Number.isNaN(pendingCreatedAt)) {
    return true;
  }

  return memoryUpdatedAt >= pendingCreatedAt;
}

function isPendingDistillExpired(pendingDistill) {
  if (!pendingDistill?.createdAt) {
    return false;
  }

  const createdAt = Date.parse(pendingDistill.createdAt);
  if (Number.isNaN(createdAt)) {
    return false;
  }

  return Date.now() - createdAt > PENDING_DISTILL_MAX_AGE_MS;
}
