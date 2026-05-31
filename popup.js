document.getElementById('show-btn').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0] && tabs[0].url.includes('claude.ai')) {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'show' });
    }
  });
});
