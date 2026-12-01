/* Gameplay left and right of the TikTok feed, pause and volume control. */
const seed = Math.floor(Math.random() * 1000);
const sides = ['left', 'right'].map((side, i) => {
    const frame = document.createElement('iframe');
    frame.className = 'nanpos-side nanpos-' + side;
    frame.allow = 'autoplay';
    frame.src = chrome.runtime.getURL('side.html') + '#' + (seed + i);
    return frame;
});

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

function applyVolume(video) {
    if (video.muted !== (volume === 0)) video.muted = volume === 0;
    if (Math.abs(video.volume - volume) > 0.01) video.volume = volume;
}

document.addEventListener('playing', (event) => {
    if (event.target.tagName !== 'VIDEO') return;
    if (displayOn) applyVolume(event.target); else event.target.pause();
}, true);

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
    [...sides, nav].forEach((element) => {
        if (!element.isConnected) document.documentElement.appendChild(element);
    });
    /* The cookie banner spans the whole width, keep its buttons reachable */
    const banner = document.querySelector('tiktok-cookie-banner');
    document.documentElement.classList.toggle('nanpos-banner', Boolean(banner));
    chrome.runtime.sendMessage({ alive: true }).catch(() => {});
}
keepInPlace();
setInterval(keepInPlace, 1000);
