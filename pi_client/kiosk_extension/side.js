/* Plays the gameplay videos of the terminal, each side starts at a different one. */
const TERMINAL = 'http://localhost:8080';
const video = document.querySelector('video');
let names = [];
let index = Number(location.hash.slice(1)) || 0;
let broken = 0;

function play() {
    video.src = TERMINAL + names[index % names.length];
    video.play().catch(() => {});
}

function next() {
    index++;
    play();
}

video.addEventListener('playing', () => { broken = 0; });
video.addEventListener('ended', next);
video.addEventListener('error', () => { if (++broken < names.length) next(); });

async function load() {
    try {
        names = await (await fetch(TERMINAL + '/api/brainrot/gameplay')).json();
    } catch (_) { }
    if (names.length) play();
}

setInterval(async () => {
    try {
        const state = await (await fetch(TERMINAL + '/api/state')).json();
        if (!state.display_on) video.pause();
        else if (video.paused && !video.ended && video.src && broken < names.length) video.play().catch(() => {});
    } catch (_) { }
}, 1000);

load();
