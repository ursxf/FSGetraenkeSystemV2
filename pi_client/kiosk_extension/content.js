/* Large mute button for the TikTok feed, pause and volume control.
   Scrolling uses TikTok's own buttons. */
const nav = document.createElement('div');
nav.className = 'nanpos-nav';

let displayOn = true;
let volume = 0.5;
let muted = null;       // unknown until read from the storage

/* Muting is done for the whole tab by background.js. Here only the opposite:
   TikTok mutes new videos by itself, which must not happen while the sound is on. */
function applyVolume(video) {
    if (muted === false && video.muted && volume > 0) video.muted = false;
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
muteButton.textContent = '🔊';
/* Kept in the browser, so it survives reloads and restarts of the terminal */
chrome.storage.local.get({ muted: false }).then((stored) => setMuted(stored.muted)).catch(() => setMuted(false));
chrome.storage.onChanged.addListener((changes) => { if (changes.muted) setMuted(changes.muted.newValue); });

muteButton.addEventListener('click', () => {
    setMuted(!muted);
    chrome.storage.local.set({ muted }).catch(() => {});   // background.js mutes the tab
    chrome.runtime.sendMessage({ mute: muted }).catch(() => {});
});

['play', 'playing'].forEach((type) => document.addEventListener(type, (event) => {
    if (event.target.tagName !== 'VIDEO') return;
    if (displayOn) applyVolume(event.target); else event.target.pause();
}, true));

/* TikTok mutes videos again after they started; give up on a video after a few tries
   instead of fighting endlessly over it */
const fights = new WeakMap();
document.addEventListener('volumechange', (event) => {
    const video = event.target;
    if (video.tagName !== 'VIDEO' || video.paused || !displayOn) return;
    const count = (fights.get(video) || 0) + 1;
    fights.set(video, count);
    if (count < 20) applyVolume(video);
}, true);
setInterval(() => {
    if (displayOn) document.querySelectorAll('video').forEach((v) => { if (!v.paused) applyVolume(v); });
}, 250);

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
