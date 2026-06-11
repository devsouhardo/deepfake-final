import { registerMessageHandlers } from './message-handlers';

registerMessageHandlers();

chrome.runtime.onInstalled.addListener(async () => {
  const { veriRealEnabled } = await chrome.storage.sync.get('veriRealEnabled');
  if (typeof veriRealEnabled !== 'boolean') {
    await chrome.storage.sync.set({ veriRealEnabled: true });
  }
  await chrome.action.setBadgeText({ text: '' });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
