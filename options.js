const memoryNav = document.querySelector("#memoryNav");
const newMemory = document.querySelector("#newMemory");
const saveMemory = document.querySelector("#saveMemory");
const deleteMemory = document.querySelector("#deleteMemory");
const exportData = document.querySelector("#exportData");
const importData = document.querySelector("#importData");
const statusLine = document.querySelector("#status");
const memoryTitle = document.querySelector("#memoryTitle");
const memoryCore = document.querySelector("#memoryCore");
const memoryFull = document.querySelector("#memoryFull");

let state = {
  memories: [],
  settings: DEFAULT_SETTINGS
};
let activeMemoryId = null;

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.style.color = isError ? "#ffb4ab" : "";
}

function getActiveMemory() {
  return state.memories.find((memory) => memory.id === activeMemoryId) || null;
}

function setActiveMemory(memoryId) {
  activeMemoryId = memoryId;
  render();
}

function renderNav() {
  memoryNav.textContent = "";

  state.memories.forEach((memory) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = memory.id === activeMemoryId ? "active" : "";

    const title = document.createElement("span");
    title.className = "nav-title";
    title.textContent = memory.title;

    const meta = document.createElement("span");
    meta.className = "nav-meta";
    meta.textContent = `核心 ${memory.core.trim().length} 字 · 详细 ${memory.full.trim().length} 字`;

    button.append(title, meta);
    button.addEventListener("click", () => setActiveMemory(memory.id));
    memoryNav.append(button);
  });
}

function renderEditor() {
  const memory = getActiveMemory();
  const hasMemory = Boolean(memory);

  memoryTitle.disabled = !hasMemory;
  memoryCore.disabled = !hasMemory;
  memoryFull.disabled = !hasMemory;
  saveMemory.disabled = !hasMemory;
  deleteMemory.disabled = !hasMemory;

  memoryTitle.value = memory?.title || "";
  memoryCore.value = memory?.core || "";
  memoryFull.value = memory?.full || "";
}

function render() {
  renderNav();
  renderEditor();
}

async function persistAndRender(message) {
  await saveState(state);
  render();
  setStatus(message);
}

async function createMemory() {
  const now = new Date().toISOString();
  const memory = normalizeMemory({
    title: "aa",
    core: "",
    full: "",
    createdAt: now,
    updatedAt: now
  });

  state.memories = [memory, ...state.memories];
  state.settings.selectedMemoryIds = Array.from(
    new Set([memory.id, ...(state.settings.selectedMemoryIds || [])])
  );
  activeMemoryId = memory.id;

  await persistAndRender("已新建记忆。");
  memoryTitle.focus();
  memoryTitle.select();
}

async function saveActiveMemory() {
  const memory = getActiveMemory();
  if (!memory) {
    return;
  }

  memory.title = memoryTitle.value.trim() || "未命名记忆";
  memory.core = memoryCore.value;
  memory.full = memoryFull.value;
  memory.updatedAt = new Date().toISOString();

  await persistAndRender("已保存。");
}

async function deleteActiveMemory() {
  const memory = getActiveMemory();
  if (!memory) {
    return;
  }

  const confirmed = window.confirm(`删除「${memory.title}」？这个操作不能撤销。`);
  if (!confirmed) {
    return;
  }

  state.memories = state.memories.filter((item) => item.id !== memory.id);
  state.settings.selectedMemoryIds = (state.settings.selectedMemoryIds || []).filter(
    (id) => id !== memory.id
  );
  activeMemoryId = state.memories[0]?.id || null;

  await persistAndRender("已删除。");
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function exportBackup() {
  downloadJson("gemini-memory-backup.json", {
    exportedAt: new Date().toISOString(),
    memories: state.memories,
    settings: state.settings
  });
  setStatus("已导出备份。");
}

async function importBackup(event) {
  const [file] = event.target.files;
  if (!file) {
    return;
  }

  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const importedMemories = Array.isArray(data.memories)
      ? data.memories.map(normalizeMemory)
      : [];

    if (importedMemories.length === 0) {
      setStatus("备份里没有可导入的记忆。", true);
      return;
    }

    const existingIds = new Set(state.memories.map((memory) => memory.id));
    const normalized = importedMemories.map((memory) => {
      if (existingIds.has(memory.id)) {
        return normalizeMemory({ ...memory, id: createId() });
      }

      return memory;
    });

    state.memories = [...normalized, ...state.memories];
    activeMemoryId = normalized[0].id;
    await persistAndRender(`已导入 ${normalized.length} 段记忆。`);
  } catch (error) {
    setStatus(`导入失败：${error.message}`, true);
  } finally {
    importData.value = "";
  }
}

async function initialize() {
  state = await loadState();
  activeMemoryId = state.memories[0]?.id || null;
  render();

  if (!activeMemoryId) {
    setStatus("可以新建一段记忆，或从弹窗点击「概括当前页」。");
  }
}

newMemory.addEventListener("click", createMemory);
saveMemory.addEventListener("click", saveActiveMemory);
deleteMemory.addEventListener("click", deleteActiveMemory);
exportData.addEventListener("click", exportBackup);
importData.addEventListener("change", importBackup);

initialize().catch((error) => {
  setStatus(`初始化失败：${error.message}`, true);
});
