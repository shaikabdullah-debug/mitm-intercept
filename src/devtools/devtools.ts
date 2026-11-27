// Registers the "MITM" tab inside DevTools. The panel page reads
// chrome.devtools.inspectedWindow.tabId itself to know which tab it belongs to.
chrome.devtools.panels.create('MITM', 'icons/icon32.png', 'panel.html');
