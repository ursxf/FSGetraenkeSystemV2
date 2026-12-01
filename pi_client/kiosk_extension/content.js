/* Large buttons for the TikTok feed, pause and volume control. */
const nav = document.createElement('div');
nav.className = 'nanpos-nav';
[['▲', -1], ['▼', 1]].forEach(([label, direction]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
        const list = document.getElementById('column-list-container');
        if (list) list.scrollBy({ top: direction * list.clientHeight, behavior: 'smooth' });
    });
    nav.appendChild(button);
});

let displayOn = true;
let volume = 0.5;
let muted = true;       // silent until the stored setting is known

function applyVolume(video) {
    const silent = muted || volume === 0;
    if (video.muted !== silent) video.muted = silent;
    if (Math.abs(video.volume - volume) > 0.01) video.volume = volume;
}

const muteButton = document.createElement('button');
muteButton.type = 'button';
nav.appendChild(muteButton);

function setMuted(value) {
    muted = value;
    muteButton.textContent = muted ? '🔇' : '🔊';
    document.querySelectorAll('video').forEach((v) => { if (!v.paused) applyVolume(v); });
}
setMuted(true);
/* Kept in the browser, so it survives reloads and restarts of the terminal */
chrome.storage.local.get({ muted: false }).then((stored) => setMuted(stored.muted)).catch(() => setMuted(false));

muteButton.addEventListener('click', () => {
    setMuted(!muted);
    chrome.storage.local.set({ muted }).catch(() => {});
    chrome.runtime.sendMessage({ mute: muted }).catch(() => {});
});

['play', 'playing'].forEach((type) => document.addEventListener(type, (event) => {
    if (event.target.tagName !== 'VIDEO') return;
    if (displayOn) applyVolume(event.target); else event.target.pause();
}, true));

/* TikTok switches the sound back on by itself, e.g. for the next video */
document.addEventListener('volumechange', (event) => {
    if (muted && event.target.tagName === 'VIDEO' && !event.target.muted) event.target.muted = true;
}, true);

/* Videos that were started before they were added to the page send no events to the document */
new MutationObserver((records) => {
    if (!muted) return;
    records.forEach((record) => record.addedNodes.forEach((node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (node.tagName === 'VIDEO') node.muted = true;
        else node.querySelectorAll('video').forEach((v) => { v.muted = true; });
    }));
}).observe(document, { childList: true, subtree: true });

chrome.runtime.onMessage.addListener((message) => {
    const wasOn = displayOn;
    displayOn = message.displayOn;
    volume = message.volume;
    const videos = [...document.querySelectorAll('video')];
    if (!displayOn) {
        videos.filter((v) => !v.paused).forEach((v) => v.pause());
    } else {
        videos.filter((v) => !v.paused).forEach(applyVolume);
        if (!wasOn) {
            const visible = videos.find((v) => {
                const r = v.getBoundingClientRect();
                return r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
            });
            if (visible) visible.play().catch(() => {});
        }
    }
});

document.addEventListener('pointerdown', () => { chrome.runtime.sendMessage({ touch: true }).catch(() => {}); }, true);

function keepInPlace() {
    /* TikTok replaces parts of the page: put everything back if it was removed */
    if (!nav.isConnected) document.documentElement.appendChild(nav);
    chrome.runtime.sendMessage({ alive: true }).catch(() => {});
}
keepInPlace();
setInterval(keepInPlace, 1000);
