/* Shared parts of the casino screens: scaling, lights, sounds, particles and
   the result screen.  The sounds are synthesized, no audio files needed. */
const Casino = (() => {
    /* ---- 1920x1200 stage scaled to the screen ---------------------------- */
    function fit() {
        const scale = Math.min(innerWidth / 1920, innerHeight / 1200);
        document.documentElement.style.setProperty('--scale', scale);
    }
    addEventListener('resize', fit);
    fit();

    /* ---- chasing bulbs around an element ---------------------------------- */
    function bulbs(container, spacing = 62) {
        const box = document.createElement('div');
        box.className = 'bulbs';
        container.appendChild(box);
        const w = container.clientWidth - 28;
        const h = container.clientHeight - 28;
        const r = 34;   // keep the corners round
        const points = [];
        const nx = Math.round((w - 2 * r) / spacing);
        const ny = Math.round((h - 2 * r) / spacing);
        for (let i = 0; i <= nx; i++) points.push([r + i * (w - 2 * r) / nx, 0]);
        for (let i = 1; i <= ny; i++) points.push([w, r + i * (h - 2 * r) / ny - (i === ny ? 0 : 0)]);
        for (let i = nx - 1; i >= 0; i--) points.push([r + i * (w - 2 * r) / nx, h]);
        for (let i = ny - 1; i >= 1; i--) points.push([0, r + i * (h - 2 * r) / ny]);
        points.forEach(([x, y], i) => {
            const b = document.createElement('div');
            b.className = `bulb b${i % 3}`;
            b.style.left = `${x}px`;
            b.style.top = `${y}px`;
            box.appendChild(b);
        });
        return box;
    }

    /* ---- sounds ------------------------------------------------------------ */
    let ctx = null;
    let master = null;
    let volume = 0.5;
    function audio() {
        if (!ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return null;
            ctx = new AC();
            master = ctx.createGain();
            master.gain.value = volume;
            const comp = ctx.createDynamicsCompressor();   // keeps the louder sounds from distorting
            master.connect(comp);
            comp.connect(ctx.destination);
        }
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
    }
    function tone(freq, dur, opt = {}) {
        const a = audio();
        if (!a) return;
        const t = a.currentTime + (opt.at || 0);
        const osc = a.createOscillator();
        const gain = a.createGain();
        osc.type = opt.type || 'square';
        osc.frequency.setValueAtTime(freq, t);
        if (opt.slide) osc.frequency.exponentialRampToValueAtTime(opt.slide, t + dur);
        if (opt.vibrato) {
            const lfo = a.createOscillator();
            const depth = a.createGain();
            lfo.frequency.value = opt.vibrato;
            depth.gain.value = freq * 0.03;
            lfo.connect(depth).connect(osc.frequency);
            lfo.start(t);
            lfo.stop(t + dur);
        }
        let node = osc;
        if (opt.lowpass) {
            const f = a.createBiquadFilter();
            f.type = 'lowpass';
            f.frequency.value = opt.lowpass;
            node.connect(f);
            node = f;
        }
        const v = opt.vol ?? 0.2;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(v, t + (opt.attack || 0.005));
        gain.gain.setValueAtTime(v, t + Math.max(dur - (opt.release || 0.05), 0.006));
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        node.connect(gain).connect(master);
        osc.start(t);
        osc.stop(t + dur + 0.02);
    }
    function noise(dur, opt = {}) {
        const a = audio();
        if (!a) return;
        const t = a.currentTime + (opt.at || 0);
        const buffer = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const src = a.createBufferSource();
        src.buffer = buffer;
        const filter = a.createBiquadFilter();
        filter.type = opt.filter || 'bandpass';
        filter.frequency.value = opt.freq || 3000;
        filter.Q.value = opt.q || 1;
        const gain = a.createGain();
        gain.gain.setValueAtTime(opt.vol ?? 0.2, t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(filter).connect(gain).connect(master);
        src.start(t);
    }
    const sfx = {
        tick() { tone(2200, 0.025, { vol: 0.12 }); noise(0.02, { freq: 5000, vol: 0.08 }); },
        click() { tone(900, 0.04, { vol: 0.15, type: 'triangle' }); },
        thunk() { tone(140, 0.12, { type: 'sine', slide: 55, vol: 0.5 }); noise(0.08, { freq: 400, vol: 0.25 }); },
        whoosh() { noise(0.35, { freq: 900, q: 0.6, vol: 0.18 }); },
        scratch() { noise(0.07, { freq: 2500 + Math.random() * 2500, q: 2, vol: 0.12 }); },
        coin(at = 0) { tone(1976, 0.07, { at, vol: 0.12 }); tone(2637, 0.25, { at: at + 0.07, vol: 0.12 }); },
        drumroll(dur) {
            for (let t = 0; t < dur; t += 0.045) noise(0.05, { at: t, freq: 220, q: 0.8, vol: 0.12 + 0.2 * t / dur });
        },
        lever() { noise(0.25, { freq: 700, vol: 0.2 }); tone(220, 0.25, { type: 'sawtooth', slide: 90, vol: 0.12, lowpass: 900 }); },
        ding() { tone(1319, 0.6, { type: 'triangle', vol: 0.25 }); tone(1760, 0.6, { type: 'triangle', vol: 0.15, at: 0.08 }); },
        jackpot() {
            const notes = [523, 659, 784, 1047, 784, 1047, 1319, 1568];
            notes.forEach((f, i) => tone(f, 0.16, { at: i * 0.11, vol: 0.18 }));
            [1047, 1319, 1568, 2093].forEach((f) => tone(f, 1.1, { at: 0.95, vol: 0.12, type: 'sawtooth', lowpass: 4000, vibrato: 6 }));
            for (let i = 0; i < 18; i++) sfx.coin(1.0 + i * 0.12 + Math.random() * 0.05);
        },
        win() {
            [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.18, { at: i * 0.12, vol: 0.18 }));
            [784, 1047, 1319].forEach((f) => tone(f, 0.8, { at: 0.5, vol: 0.12, type: 'triangle' }));
            for (let i = 0; i < 6; i++) sfx.coin(0.6 + i * 0.15);
        },
        even() { [784, 988, 1175].forEach((f, i) => tone(f, 0.35, { at: i * 0.14, vol: 0.16, type: 'triangle' })); },
        gavel() {   /* the judge's hammer, three times */
            [0, 0.35, 0.7].forEach((at) => {
                tone(180, 0.18, { at, type: 'sine', slide: 70, vol: 0.6 });
                noise(0.12, { at, freq: 900, q: 0.7, vol: 0.4 });
            });
            tone(1047, 0.25, { at: 1.15, type: 'triangle', vol: 0.12 });
            tone(784, 0.6, { at: 1.35, type: 'triangle', vol: 0.12 });
        },
        lose() {   /* wah wah wah waaah */
            [[392, 0.45], [370, 0.45], [349, 0.45], [330, 1.5]].forEach(([f, d], i) =>
                tone(f, d, { at: i * 0.5, type: 'sawtooth', vol: 0.22, lowpass: 1200, vibrato: i === 3 ? 5 : 0, attack: 0.04 }));
        },
    };

    /* ---- coins and confetti ----------------------------------------------- */
    let canvas = null;
    let particles = [];
    let running = false;
    function fx() {
        if (!canvas) {
            canvas = document.createElement('canvas');
            canvas.id = 'fx';
            document.body.appendChild(canvas);
        }
        canvas.width = innerWidth;
        canvas.height = innerHeight;
        return canvas.getContext('2d');
    }
    function burst(kind, count, from = null) {
        const g = fx();
        const s = Math.min(innerWidth / 1920, innerHeight / 1200);
        for (let i = 0; i < count; i++) {
            const p = {
                kind,
                x: from ? from[0] : Math.random() * innerWidth,
                y: from ? from[1] : -40 - Math.random() * innerHeight * 0.6,
                vx: from ? (Math.random() - 0.5) * 26 * s : (Math.random() - 0.5) * 3 * s,
                vy: from ? (-14 - Math.random() * 16) * s : (4 + Math.random() * 6) * s,
                r: (kind === 'coin' ? 22 + Math.random() * 14 : 9 + Math.random() * 8) * s,
                spin: Math.random() * Math.PI * 2,
                vspin: 0.08 + Math.random() * 0.2,
                rot: Math.random() * Math.PI,
                color: ['#f5c518', '#ff2d75', '#00e5ff', '#4ee07a', '#ffffff', '#ff8a00'][Math.floor(Math.random() * 6)],
            };
            particles.push(p);
        }
        if (!running) {
            running = true;
            requestAnimationFrame(() => step(g, s));
        }
    }
    function step(g, s) {
        g.clearRect(0, 0, canvas.width, canvas.height);
        particles = particles.filter((p) => p.y < canvas.height + 80);
        for (const p of particles) {
            p.vy += 0.45 * s;
            p.vx *= 0.99;
            p.x += p.vx;
            p.y += p.vy;
            p.spin += p.vspin;
            p.rot += 0.05;
            g.save();
            g.translate(p.x, p.y);
            if (p.kind === 'coin') {
                const w = Math.abs(Math.cos(p.spin)) * p.r + 2;
                const grad = g.createLinearGradient(-w, -p.r, w, p.r);
                grad.addColorStop(0, '#fff3b0');
                grad.addColorStop(0.45, '#f5c518');
                grad.addColorStop(1, '#8a5a00');
                g.fillStyle = grad;
                g.beginPath();
                g.ellipse(0, 0, w, p.r, 0, 0, Math.PI * 2);
                g.fill();
                g.strokeStyle = '#7a4a00';
                g.lineWidth = 2 * s;
                g.stroke();
                if (w > p.r * 0.5) {
                    g.fillStyle = 'rgba(110, 70, 0, .8)';
                    g.font = `900 ${p.r * 1.1}px sans-serif`;
                    g.textAlign = 'center';
                    g.textBaseline = 'middle';
                    g.scale(w / p.r, 1);
                    g.fillText('€', 0, 1);
                }
            } else {
                g.rotate(p.rot);
                g.scale(1, Math.cos(p.spin));
                g.fillStyle = p.color;
                g.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
            }
            g.restore();
        }
        if (particles.length) requestAnimationFrame(() => step(g, s));
        else {
            running = false;
            g.clearRect(0, 0, canvas.width, canvas.height);
        }
    }
    function rain(kind, total, seconds) {
        const waves = Math.ceil(seconds * 6);
        for (let i = 0; i < waves; i++) setTimeout(() => burst(kind, Math.ceil(total / waves)), i * 166);
    }

    /* ---- keep the session alive while playing --------------------------- */
    let lastTouch = 0;
    document.addEventListener('pointerdown', () => {
        audio();   // first touch unlocks the sound
        if (Date.now() - lastTouch > 3000) {
            lastTouch = Date.now();
            fetch('/api/touch', { method: 'POST' }).catch(() => {});
        }
    }, true);

    function post(url) {
        return fetch(url, { method: 'POST' }).catch(() => {}).then(() => { location.href = '/'; });
    }
    function goIdle() {
        fetch('/reset').catch(() => {}).then(() => { location.href = '/'; });
    }

    function euro(cents) {
        return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
    }
    function category(factor) {
        if (factor === 0) return 'jackpot';
        if (factor < 100) return 'win';
        if (factor === 100) return 'even';
        return 'lose';
    }
    /* Symbol for every outcome, for the slot machine, scratch card and cups */
    const SYMBOLS = { jackpot: ['🍺', '7️⃣', '👑'], win: ['💰', '💎', '🍀'], even: ['🔔', '🍒', '⭐'], lose: ['💀', '🤡', '🧨', '🔥'] };
    function withSymbols(outcomes) {
        const used = new Set(outcomes.map((o) => o.symbol).filter(Boolean));
        return outcomes.map((o) => {
            const cat = category(o.factor);
            let symbol = o.symbol;
            if (!symbol) {
                symbol = SYMBOLS[cat].find((s) => !used.has(s)) || ['🎲', '🃏', '🎯', '🪙'].find((s) => !used.has(s)) || '❔';
                used.add(symbol);
            }
            return { ...o, symbol, cat, label: o.label || `${String(o.factor / 100).replace('.', ',')}× Preis` };
        });
    }

    /* ---- the result -------------------------------------------------------- */
    const HEADLINES = { jackpot: 'JACKPOT!', win: 'GEWONNEN!', even: 'GLÜCK GEHABT', lose: 'VERLOREN!' };
    function showResult(data) {
        const o = data.outcomes[data.outcome];
        const cat = o.cat;
        const box = document.getElementById('result');
        box.classList.add(cat);
        box.querySelector('.headline').textContent = HEADLINES[cat];
        const outcome = box.querySelector('.outcome');
        outcome.textContent = `${o.symbol} ${o.label} ${o.symbol}`;
        outcome.className = `outcome cat-${cat}`;
        const price = data.price;
        const pay = data.fake ? data.would_pay : data.paid;   // the fake mode shows the outcome as if it counted
        let line;
        if (pay === 0) line = `Dein ${data.product} geht aufs Haus! Du bekommst ${euro(price)} zurück.`;
        else if (pay === price) line = `Du zahlst ganz normal ${euro(price)} für ${data.product}.`;
        else line = `Du zahlst ${euro(pay)} statt ${euro(price)} für ${data.product}.`;
        const detail = box.querySelector('.detail');
        detail.innerHTML = '';
        detail.append(line);
        if (!data.fake) detail.append(document.createElement('br'), `Neues Guthaben: ${euro(data.new_balance)}`);
        box.classList.add('show');
        const stage = document.querySelector('.stage');
        if (cat === 'jackpot') {
            sfx.jackpot();
            rain('coin', 160, 3.5);
            rain('confetti', 160, 3);
            document.querySelector('.cabinet')?.classList.add('fast');
        } else if (cat === 'win') {
            sfx.win();
            rain('coin', 70, 2);
            rain('confetti', 80, 2);
        } else if (cat === 'even') {
            sfx.even();
            rain('confetti', 60, 1.5);
        } else {
            sfx.lose();
            const flash = document.createElement('div');
            flash.className = 'flash';
            flash.style.background = 'radial-gradient(circle, rgba(255,0,40,.2), rgba(255,0,40,.8))';
            document.body.appendChild(flash);
            stage.classList.add('shake');
        }
        if (data.fake && pay !== price) {
            let shown = false;
            const legal = () => {
                if (shown) return;
                shown = true;
                showLegal(data, box);
            };
            box.querySelector('button').addEventListener('click', legal);
            setTimeout(legal, 6000);
        } else {
            box.querySelector('button').addEventListener('click', goIdle);
            setTimeout(goIdle, 12000);
        }
    }

    /* Fake mode: the outcome does not count, the normal price stays */
    function showLegal(data, result) {
        const box = document.getElementById('legal');
        box.querySelector('.detail').append(
            `Du zahlst ganz normal ${euro(data.paid)} für ${data.product}.`,
            document.createElement('br'),
            `Neues Guthaben: ${euro(data.new_balance)}`,
        );
        result.classList.remove('show');
        document.querySelector('.stage').classList.remove('shake');
        box.classList.add('show');
        sfx.gavel();
        box.querySelector('button').addEventListener('click', goIdle);
        setTimeout(goIdle, 14000);
    }

    function shuffle(list) {
        for (let i = list.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [list[i], list[j]] = [list[j], list[i]];
        }
        return list;
    }

    return {
        bulbs, sfx, burst, rain, post, goIdle, euro, category, withSymbols, showResult, shuffle,
        setVolume(v) { volume = v * 0.9; if (master) master.gain.value = volume; },
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    };
})();
