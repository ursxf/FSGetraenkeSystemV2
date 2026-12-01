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
let muted = false;
let mutePending = 0;    // ignore older states from the terminal right after a tap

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
setMuted(false);

muteButton.addEventListener('click', () => {
    setMuted(!muted);
    mutePending = Date.now() + 2000;
    chrome.runtime.sendMessage({ mute: muted }).catch(() => {});
});

document.addEventListener('playing', (event) => {
    if (event.target.tagName !== 'VIDEO') return;
    if (displayOn) applyVolume(event.target); else event.target.pause();
}, true);

chrome.runtime.onMessage.addListener((message) => {
    const wasOn = displayOn;
    displayOn = message.displayOn;
    volume = message.volume;
    if (message.muted !== muted && Date.now() > mutePending) setMuted(message.muted);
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
