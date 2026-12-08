/* Switches the kiosk tab between the terminal and the TikTok feed. Runs outside of
   the pages, so a scanned card brings the terminal back even if TikTok hangs. */
const TERMINAL = 'http://localhost:8080';
const FEED = 'https://www.tiktok.com/foryou';
const LOAD_TIMEOUT = 20000;     // no sign of life from the feed: use the built-in feed ...
const RETRY_AFTER = 300000;     // ... and try TikTok again later

let lastSign = 0;       // last message from the feed page
let blockedUntil = 0;
let failures = 0;       // consecutive failed state requests
let feedMuted = false;  // mute button of the feed, applied to the whole tab

/* Muting the tab instead of the videos: TikTok cannot switch it back on */
const mutedLoaded = chrome.storage.local.get({ muted: false }).then((stored) => { feedMuted = stored.muted; });

function isTikTok(url) {
    return url.startsWith('https://www.tiktok.com/');
}

async function setTabMuted(tab, muted) {
    if (!tab.mutedInfo || tab.mutedInfo.muted !== muted) await chrome.tabs.update(tab.id, { muted });
}

function isFeed(url) {
    return url === 'https://www.tiktok.com/' || /^https:\/\/www\.tiktok\.com\/(foryou|[a-z-]+\/foryou|@[^/]+\/(video|photo)\/)/.test(url);
}

async function getState() {
    try {
        const response = await fetch(TERMINAL + '/api/state', { cache: 'no-store', signal: AbortSignal.timeout(2000) });
        failures = 0;
        return await response.json();
    } catch (_) {
        failures++;
        return null;
    }
}

async function tick() {
    await mutedLoaded;
    const state = await getState();
    if (!state && failures < 5) return;     // e.g. short restart of the terminal
    const tabs = await chrome.tabs.query({});
    if (!tabs.length) return;
    tabs.sort((a, b) => a.id - b.id);
    const tab = tabs[0];
    if (tabs.length > 1) await chrome.tabs.remove(tabs.slice(1).map((t) => t.id));  // no popups in the kiosk

    const url = tab.pendingUrl || tab.url || '';
    const onTerminal = url.startsWith(TERMINAL);
    await setTabMuted(tab, isTikTok(url) && feedMuted);    // never mute the terminal's sounds
    const wanted = state && state.mode === 'idle' && state.brainrot && state.brainrot_tiktok;

    if (!wanted) {
        if (!onTerminal) await chrome.tabs.update(tab.id, { url: TERMINAL + '/', muted: false });
        return;
    }
    const now = Date.now();
    if (now < blockedUntil) {
        if (!onTerminal) await chrome.tabs.update(tab.id, { url: TERMINAL + '/', muted: false });
        return;
    }
    if (!isFeed(url)) {
        lastSign = now;
        await chrome.tabs.update(tab.id, { url: FEED, muted: feedMuted });
    } else if (now - lastSign > LOAD_TIMEOUT) {
        blockedUntil = now + RETRY_AFTER;
    } else {
        chrome.tabs.sendMessage(tab.id, { displayOn: state.display_on, volume: state.brainrot_volume }).catch(() => {});
    }
}

let running = false;
async function safeTick() {
    if (running) return;
    running = true;
    try { await tick(); } catch (_) { /* tab was just closed or is navigating */ }
    running = false;
}

chrome.storage.onChanged.addListener((changes) => {
    if (!changes.muted) return;
    feedMuted = changes.muted.newValue;
    safeTick();
});

/* Wakes the worker up as well: the terminal must never stay muted */
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url && change.url.startsWith(TERMINAL)) setTabMuted(tab, false).catch(() => {});
});

chrome.runtime.onMessage.addListener((message) => {
    lastSign = Date.now();
    if (message.mute !== undefined) {
        fetch(TERMINAL + '/api/brainrot/mute', { method: 'POST', body: new URLSearchParams({ muted: message.mute }) }).catch(() => {});
    }
    if (message.touch) fetch(TERMINAL + '/api/brainrot/touch', { method: 'POST' }).catch(() => {});
});

/* The extension API calls in tick() keep the worker alive, the alarm restarts it if it still dies */
lastSign = Date.now();
setInterval(safeTick, 500);
chrome.alarms.create('wake', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(safeTick);
chrome.runtime.onStartup.addListener(safeTick);
chrome.runtime.onInstalled.addListener(safeTick);
