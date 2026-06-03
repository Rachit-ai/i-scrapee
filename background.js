
// Track popup window per tab
var popupPorts = {};  // tabId → runtime Port (from popup)

// When extension icon clicked → open floating popup window
chrome.action.onClicked.addListener((tab) => {
    chrome.windows.create({
        url: chrome.runtime.getURL(`popup.html?tabId=${tab.id}&url=${encodeURIComponent(tab.url)}`),
        type: "popup",
        width: 1180,
        height: 720
    });
});

// Long-lived connection from popup
chrome.runtime.onConnect.addListener((port) => {
    if (port.name && port.name.startsWith('scrapee-popup-')) {
        var tabId = parseInt(port.name.replace('scrapee-popup-', ''));
        popupPorts[tabId] = port;
        port.onDisconnect.addListener(() => { delete popupPorts[tabId]; });
    }
});

// Relay tab load events to popup
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && popupPorts[tabId]) {
        try {
            popupPorts[tabId].postMessage({ type: 'tabLoaded', tabId });
        } catch(e) {}
    }
    if (changeInfo.status === 'loading' && popupPorts[tabId]) {
        try {
            popupPorts[tabId].postMessage({ type: 'tabLoading', tabId });
        } catch(e) {}
    }
});
