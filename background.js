const GEMINI_URLS = ["https://gemini.google.com/*", "https://bard.google.com/*"];

async function reloadGeminiTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
    await Promise.allSettled(
      tabs
        .filter((tab) => typeof tab.id === "number")
        .map((tab) => chrome.tabs.reload(tab.id))
    );
  } catch (error) {
    console.warn("Gemini Memory Injector: failed to refresh Gemini tabs", error);
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install" || details.reason === "update") {
    reloadGeminiTabs();
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "inject-selected-memory") {
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "injectSelectedMemories" });
  } catch (error) {
    console.warn("Gemini Memory Injector: command injection failed", error);
  }
});
