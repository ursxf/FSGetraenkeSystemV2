/* The four games.  The outcome is already decided and booked by the terminal,
   every game only shows it: data.outcome is the index into data.outcomes. */
const Games = (() => {
    const AUTO_PLAY = 20000;   // nobody plays: show the outcome anyway
    const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    };
    const SVG = 'http://www.w3.org/2000/svg';
    const svg = (tag, attrs = {}) => {
        const e = document.createElementNS(SVG, tag);
        Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
        return e;
    };
    const easeOutQuart = (t) => 1 - (1 - t) ** 4;
    const easeOutCubic = (t) => 1 - (1 - t) ** 3;

    /* Pay table; *combo* turns an outcome into what is shown in the symbol column */
    function paytable(data, title, combo, withChance = true) {
        const box = el('div', 'paytable');
        box.appendChild(el('h3', 'gold-text', title));
        data.outcomes.forEach((o, i) => {
            const row = el('div', `payrow cat-${o.cat}`);
            row.dataset.index = i;
            row.appendChild(el('span', 'sym', combo(o)));
            const label = el('span', '', o.label);
            row.appendChild(label);
            if (withChance) row.appendChild(el('span', 'chance', `${Math.round(o.chance)} %`));
            box.appendChild(row);
        });
        return box;
    }
    function markHit(data) {
        document.querySelector(`.payrow[data-index="${data.outcome}"]`)?.classList.add('hit');
    }
    function finish(data, delay = 900) {
        markHit(data);
        setTimeout(() => Casino.showResult(data), delay);
    }
    /* Calls *play* once: on the button, on *extra* triggers or after AUTO_PLAY */
    function onPlay(button, play, extra = []) {
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            button.disabled = true;
            button.classList.remove('pulse');
            play();
        };
        button.addEventListener('click', go);
        extra.forEach((fn) => fn(go));
        setTimeout(go, AUTO_PLAY);
    }

    /* ======================================================================
       Glücksrad: the share of every outcome on the wheel equals its chance
       ====================================================================== */
    function wheel(root, data) {
        const R = 410;
        const wrap = el('div', 'wheel-wrap');
        wrap.appendChild(el('div', 'wheel-shadow'));
        const s = svg('svg', { class: 'board', viewBox: '-440 -440 880 880' });
        const defs = svg('defs');
        defs.innerHTML = `
            <radialGradient id="g-jackpot"><stop offset="0" stop-color="#fff3b0"/><stop offset=".6" stop-color="#f5c518"/><stop offset="1" stop-color="#b8860b"/></radialGradient>
            <radialGradient id="g-win"><stop offset="0" stop-color="#7dffaa"/><stop offset=".6" stop-color="#1fa64a"/><stop offset="1" stop-color="#0b5a26"/></radialGradient>
            <radialGradient id="g-even"><stop offset="0" stop-color="#a8c8ff"/><stop offset=".6" stop-color="#2b6fd6"/><stop offset="1" stop-color="#123a7a"/></radialGradient>
            <radialGradient id="g-lose"><stop offset="0" stop-color="#ff7a8a"/><stop offset=".6" stop-color="#c8102e"/><stop offset="1" stop-color="#5a0010"/></radialGradient>
            <radialGradient id="g-lose2"><stop offset="0" stop-color="#555"/><stop offset=".6" stop-color="#1a1a1a"/><stop offset="1" stop-color="#000"/></radialGradient>
            <linearGradient id="g-rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".4" stop-color="#d4a017"/><stop offset=".7" stop-color="#8a5a00"/><stop offset="1" stop-color="#f5c518"/></linearGradient>`;
        s.appendChild(defs);
        const spin = svg('g', { class: 'wheel-spin' });
        s.appendChild(spin);

        /* split every outcome into pieces of about 1/16 of the wheel and interleave them */
        const pieces = [];
        data.outcomes.forEach((o, i) => {
            const n = Math.max(1, Math.round(o.chance / 100 * 16));
            for (let k = 0; k < n; k++) pieces.push({ i, pos: (k + 0.5) / n + i * 1e-3, size: o.chance / 100 * 360 / n });
        });
        pieces.sort((a, b) => a.pos - b.pos);
        let angle = 0;
        let lose = 0;
        const point = (r, a) => [r * Math.sin(a * Math.PI / 180), -r * Math.cos(a * Math.PI / 180)];
        pieces.forEach((p) => {
            const o = data.outcomes[p.i];
            p.from = angle;
            p.to = angle + p.size;
            angle = p.to;
            const [x0, y0] = point(R, p.from);
            const [x1, y1] = point(R, p.to);
            const fill = o.cat === 'lose' ? (lose++ % 2 ? 'url(#g-lose2)' : 'url(#g-lose)') : `url(#g-${o.cat})`;
            const g = svg('g', { class: 'slice' });
            g.appendChild(svg('path', {
                d: `M0 0 L${x0} ${y0} A${R} ${R} 0 ${p.size > 180 ? 1 : 0} 1 ${x1} ${y1} Z`,
                fill, stroke: '#f5c518', 'stroke-width': 4,
            }));
            const mid = (p.from + p.to) / 2;
            const label = svg('text', { class: 'slice-label', transform: `rotate(${mid - 90}) translate(${R * 0.47} 0)`, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
            label.textContent = o.label;
            const sym = svg('text', { class: 'slice-sym', transform: `rotate(${mid}) translate(0 ${-R * 0.86})`, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
            sym.textContent = o.symbol;
            if (p.size < 14) label.setAttribute('font-size', '22px');
            g.append(label, sym);
            spin.appendChild(g);
            p.node = g;
        });
        /* golden rim with lights */
        s.appendChild(svg('circle', { r: R + 14, fill: 'none', stroke: 'url(#g-rim)', 'stroke-width': 30 }));
        for (let k = 0; k < 32; k++) {
            const [x, y] = point(R + 14, k * 360 / 32);
            s.appendChild(svg('circle', { cx: x, cy: y, r: 8, fill: '#fff6c2', class: `rim-bulb${k % 2 ? ' odd' : ''}`, style: 'filter: drop-shadow(0 0 6px #ffd84a)' }));
        }
        wrap.appendChild(s);
        const pointer = svg('svg', { class: 'pointer', viewBox: '0 0 90 120' });
        pointer.innerHTML = `<defs><linearGradient id="g-ptr" x1="0" x2="1"><stop offset="0" stop-color="#8a0016"/><stop offset=".5" stop-color="#ff4058"/><stop offset="1" stop-color="#8a0016"/></linearGradient></defs>
            <path d="M45 118 L8 30 A40 40 0 1 1 82 30 Z" fill="url(#g-ptr)" stroke="#f5c518" stroke-width="5"/>
            <circle cx="45" cy="34" r="12" fill="#f5c518"/>`;
        wrap.appendChild(pointer);
        wrap.appendChild(el('div', 'hub', '🎰'));
        root.appendChild(wrap);

        const side = el('div', 'side');
        side.appendChild(paytable(data, 'Gewinnplan', (o) => o.symbol));
        const button = el('button', 'btn-casino pulse', 'Drehen!');
        side.appendChild(button);
        side.appendChild(el('div', 'hint', 'Am Rad wischen oder Knopf drücken'));
        root.appendChild(side);

        /* idle: turn slowly */
        let rotation = Math.random() * 360;
        let idle = true;
        const idleTurn = () => {
            if (!idle) return;
            rotation += 0.06;
            spin.setAttribute('transform', `rotate(${rotation})`);
            requestAnimationFrame(idleTurn);
        };
        idleTurn();

        const pieceAt = (rot) => {
            const a = ((-rot % 360) + 360) % 360;   // wheel angle under the pointer
            return pieces.findIndex((p) => a >= p.from && a < p.to);
        };
        function play() {
            idle = false;
            const targets = pieces.filter((p) => p.i === data.outcome);
            const p = targets[Math.floor(Math.random() * targets.length)];
            const at = p.from + p.size * (0.2 + Math.random() * 0.6);
            const start = rotation;
            const end = start + 360 * 7 + ((((-at - start) % 360) + 360) % 360);
            const duration = 8000;
            const t0 = performance.now();
            let last = pieceAt(start);
            let lastTick = 0;
            Casino.sfx.whoosh();
            const frame = (now) => {
                const t = Math.min((now - t0) / duration, 1);
                rotation = start + (end - start) * easeOutQuart(t);
                spin.setAttribute('transform', `rotate(${rotation})`);
                const current = pieceAt(rotation);
                if (current !== last) {
                    last = current;
                    if (now - lastTick > 35) {
                        lastTick = now;
                        Casino.sfx.tick();
                        pointer.classList.add('flick');
                        requestAnimationFrame(() => pointer.classList.remove('flick'));
                    }
                }
                if (t < 1) requestAnimationFrame(frame);
                else {
                    p.node.classList.add('winner');
                    Casino.sfx.ding();
                    finish(data, 1300);
                }
            };
            requestAnimationFrame(frame);
        }
        let swipe = null;
        onPlay(button, play, [(go) => {
            wrap.addEventListener('pointerdown', (e) => { swipe = [e.clientX, e.clientY]; });
            wrap.addEventListener('pointerup', (e) => {
                if (swipe && Math.hypot(e.clientX - swipe[0], e.clientY - swipe[1]) > 40) go();
                swipe = null;
            });
        }]);
    }

    /* ======================================================================
       Einarmiger Bandit: three of a kind on the line, the pay table says what
       ====================================================================== */
    function slots(root, data) {
        const CELL = 168;
        const symbols = data.outcomes.map((o) => o.symbol);
        const fillers = ['🍋', '🍉', '🍇', '⭐', '🍒', '🔔'].filter((f) => !symbols.includes(f));
        const pool = [...symbols, ...fillers.slice(0, Math.max(2, 7 - symbols.length))];
        const target = data.outcomes[data.outcome].symbol;

        const side = el('div', 'side');
        side.appendChild(paytable(data, 'Gewinnplan', (o) => o.symbol.repeat(3), false));
        root.appendChild(side);

        const machine = el('div', 'machine');
        const topper = el('div', 'topper');
        topper.appendChild(el('span', 'neon flicker', '★ 3 GLEICHE GEWINNEN ★'));
        machine.appendChild(topper);
        const reels = el('div', 'reels');
        const strips = [];
        for (let r = 0; r < 3; r++) {
            const reel = el('div', 'reel');
            const strip = el('div', 'strip');
            const count = 30 + r * 8;
            const cells = [];
            for (let k = 0; k < count; k++) cells.push(pool[Math.floor(Math.random() * pool.length)]);
            cells.push(target, pool[Math.floor(Math.random() * pool.length)]);
            cells.forEach((c) => strip.appendChild(el('div', 'cell', c)));
            reel.appendChild(strip);
            reels.appendChild(reel);
            strips.push({ strip, end: -(cells.length - 3) * CELL, node: strip.children[cells.length - 2] });
        }
        machine.appendChild(reels);
        const payline = el('div', 'payline');
        machine.appendChild(payline);
        const tray = el('div', 'tray');
        const button = el('button', 'btn-casino red pulse', 'Spin!');
        tray.appendChild(button);
        machine.appendChild(tray);
        root.appendChild(machine);

        const lever = el('div', 'lever');
        lever.append(el('div', 'socket'));
        const rod = el('div', 'rod');
        const knob = el('div', 'knob');
        lever.append(rod, knob);
        root.appendChild(lever);

        function pull() {
            Casino.sfx.lever();
            const timing = { duration: 700, easing: 'ease-in-out' };
            rod.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.05)', offset: 0.35 }, { transform: 'scaleY(-0.75)', offset: 0.5 }, { transform: 'scaleY(0.05)', offset: 0.75 }, { transform: 'scaleY(1)' }], timing);
            knob.animate([{ transform: 'translateY(0) scale(1)' }, { transform: 'translateY(380px) scale(1.35)', offset: 0.35 }, { transform: 'translateY(660px) scale(1.1)', offset: 0.5 }, { transform: 'translateY(380px) scale(1.35)', offset: 0.75 }, { transform: 'translateY(0) scale(1)' }], timing);
        }

        function spinReel(reel, delay, duration, suspense) {
            return new Promise((resolve) => {
                setTimeout(() => {
                    const t0 = performance.now();
                    const over = CELL * 0.28;
                    let lastCell = 0;
                    let lastY = 0;
                    const frame = (now) => {
                        const t = Math.min((now - t0) / duration, 1);
                        let y;
                        if (t < 0.92) y = (reel.end - over) * easeOutCubic(t / 0.92);
                        else y = reel.end - over + over * easeOutCubic((t - 0.92) / 0.08);   // spring back
                        reel.strip.style.transform = `translateY(${y}px)`;
                        const speed = Math.abs(y - lastY);
                        lastY = y;
                        reel.strip.style.filter = speed > 25 ? `blur(${Math.min(speed / 12, 7)}px)` : 'none';
                        const cell = Math.floor(-y / CELL);
                        if (cell !== lastCell && speed < 60) Casino.sfx.tick();
                        lastCell = cell;
                        if (t < 1) requestAnimationFrame(frame);
                        else {
                            Casino.sfx.thunk();
                            resolve();
                        }
                    };
                    requestAnimationFrame(frame);
                    if (suspense) Casino.sfx.drumroll(duration / 1000 - 0.2);
                }, delay);
            });
        }

        async function play() {
            pull();
            button.classList.add('pressed');
            setTimeout(() => button.classList.remove('pressed'), 200);
            await Casino.sleep(350);
            document.getElementById('cabinet').classList.add('fast');
            await Promise.all([
                spinReel(strips[0], 0, 2300),
                spinReel(strips[1], 150, 3100),
                spinReel(strips[2], 300, 4900, true),
            ]);
            document.getElementById('cabinet').classList.remove('fast');
            payline.classList.add('flash');
            strips.forEach((r) => r.node.classList.add('win'));
            finish(data, 1400);
        }
        onPlay(button, play, [(go) => lever.addEventListener('pointerdown', go)]);
    }

    /* ======================================================================
       Rubbellos: three equal symbols under the silver coating
       ====================================================================== */
    function scratch(root, data) {
        const target = data.outcomes[data.outcome].symbol;
        const others = data.outcomes.map((o) => o.symbol).filter((s) => s !== target);
        const decoys = [];
        others.forEach((s) => decoys.push(s, s));
        ['🍋', '⭐', '🍉', '🍇'].forEach((s) => decoys.push(s, s));
        const cells = Casino.shuffle([target, target, target, ...Casino.shuffle(decoys).slice(0, 6)]);

        const ticket = el('div', 'ticket');
        ticket.appendChild(el('h2', '', '★ Goldenes Los ★'));
        ticket.appendChild(el('p', '', '3 gleiche Symbole = Gewinn laut Plan'));
        const area = el('div', 'scratch-area');
        const grid = el('div', 'grid');
        cells.forEach((c) => grid.appendChild(el('div', c === target ? 'hit-cell' : '', c)));
        area.appendChild(grid);
        const canvas = el('canvas');
        canvas.width = 662;
        canvas.height = 662;
        area.appendChild(canvas);
        ticket.appendChild(area);
        root.appendChild(ticket);

        const side = el('div', 'side');
        side.appendChild(paytable(data, 'Gewinnplan', (o) => o.symbol.repeat(3), false));
        side.appendChild(el('div', 'hint neon cyan flicker', 'Mit dem Finger freirubbeln!'));
        const button = el('button', 'btn-ghost', 'Alles aufdecken');
        side.appendChild(button);
        root.appendChild(side);

        /* silver coating, one field per symbol */
        const g = canvas.getContext('2d');
        for (let k = 0; k < 9; k++) {
            const x = (k % 3) * 226;
            const y = Math.floor(k / 3) * 226;
            const grad = g.createLinearGradient(x, y, x + 210, y + 210);
            grad.addColorStop(0, '#e8e8e8');
            grad.addColorStop(0.45, '#9a9a9a');
            grad.addColorStop(0.55, '#d0d0d0');
            grad.addColorStop(1, '#7a7a7a');
            g.fillStyle = grad;
            g.beginPath();
            g.roundRect(x, y, 210, 210, 22);
            g.fill();
            for (let d = 0; d < 260; d++) {
                g.fillStyle = `rgba(${Math.random() > 0.5 ? '255,255,255' : '60,60,60'},${Math.random() * 0.35})`;
                g.fillRect(x + Math.random() * 210, y + Math.random() * 210, 2, 2);
            }
            g.fillStyle = 'rgba(90, 90, 90, .55)';
            g.font = '900 96px Impact, "Arial Black", sans-serif';
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText('?', x + 105, y + 110);
        }

        let revealed = false;
        let touched = 0;
        function reveal() {
            if (revealed) return;
            revealed = true;
            canvas.style.opacity = 0;
            canvas.style.pointerEvents = 'none';
            setTimeout(() => {
                grid.classList.add('done');
                grid.querySelectorAll('.hit-cell').forEach((c) => c.classList.add('win'));
                Casino.sfx.ding();
                finish(data, 1500);
            }, 700);
        }
        function progress() {
            const pixels = g.getImageData(0, 0, 662, 662).data;
            let cleared = 0;
            let total = 0;
            for (let y = 4; y < 662; y += 8) {
                for (let x = 4; x < 662; x += 8) {
                    if (x % 226 > 210 || y % 226 > 210) continue;   // gaps between the fields
                    total++;
                    if (pixels[(y * 662 + x) * 4 + 3] < 40) cleared++;
                }
            }
            return cleared / total;
        }
        let last = null;
        let lastSound = 0;
        const pos = (e) => {
            const r = canvas.getBoundingClientRect();
            return [(e.clientX - r.left) * 662 / r.width, (e.clientY - r.top) * 662 / r.height];
        };
        canvas.addEventListener('pointerdown', (e) => {
            last = pos(e);
            canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', (e) => {
            if (!last || revealed) return;
            const p = pos(e);
            g.globalCompositeOperation = 'destination-out';
            g.lineWidth = 78;
            g.lineCap = 'round';
            g.beginPath();
            g.moveTo(...last);
            g.lineTo(...p);
            g.stroke();
            last = p;
            const now = performance.now();
            if (now - lastSound > 70) {
                lastSound = now;
                Casino.sfx.scratch();
            }
            if (++touched % 12 === 0 && progress() > 0.55) reveal();
        });
        const stop = () => {
            last = null;
            if (!revealed && touched && progress() > 0.55) reveal();
        };
        canvas.addEventListener('pointerup', stop);
        canvas.addEventListener('pointercancel', stop);
        button.addEventListener('click', reveal);
        setTimeout(reveal, AUTO_PLAY + 15000);
    }

    /* ======================================================================
       Hütchenspiel: a prize lies under every cup, the cups are shuffled
       ====================================================================== */
    const CHIP = { jackpot: '#d4a017', win: '#1fa64a', even: '#2b6fd6', lose: '#c8102e' };
    function cups(root, data) {
        const table = el('div', 'table');
        root.appendChild(table);
        const X = [250, 700, 1150];   // left edge of the cups on the table
        const boxes = X.map((x, k) => {
            const box = el('div', 'cupbox');
            box.style.left = `${x}px`;
            box.dataset.slot = k;
            box.appendChild(el('div', 'shadow'));
            const token = el('div', 'token');
            box.appendChild(token);
            const cup = svg('svg', { class: 'cup', viewBox: '0 0 300 360' });
            cup.innerHTML = `<defs>
                <linearGradient id="cup${k}" x1="0" x2="1"><stop offset="0" stop-color="#5a0010"/><stop offset=".3" stop-color="#e0203c"/><stop offset=".45" stop-color="#ff8a9a"/><stop offset=".6" stop-color="#d01834"/><stop offset="1" stop-color="#4a000c"/></linearGradient>
                <linearGradient id="band${k}" x1="0" x2="1"><stop offset="0" stop-color="#8a5a00"/><stop offset=".45" stop-color="#fff3b0"/><stop offset="1" stop-color="#8a5a00"/></linearGradient></defs>
                <path d="M70 20 Q150 0 230 20 L285 330 Q150 370 15 330 Z" fill="url(#cup${k})"/>
                <path d="M57 95 Q150 80 243 95 L248 122 Q150 106 52 122 Z" fill="url(#band${k})"/>
                <path d="M30 262 Q150 245 270 262 L274 290 Q150 272 26 290 Z" fill="url(#band${k})"/>
                <ellipse cx="150" cy="22" rx="80" ry="14" fill="#7a0016"/>
                <text x="150" y="205" text-anchor="middle" font-size="70" fill="rgba(255,255,255,.25)" font-family="Impact, sans-serif">?</text>`;
            box.appendChild(cup);
            table.appendChild(box);
            return box;
        });
        const hint = el('div', 'cups-hint neon', 'Unter jedem Becher liegt ein Preis …');
        root.appendChild(hint);

        function fill(box, outcome) {
            const token = box.querySelector('.token');
            token.style.setProperty('--chip', CHIP[outcome.cat]);
            token.textContent = outcome.symbol;
            token.appendChild(el('span', '', outcome.label));
            token.classList.add('show');
        }
        /* prizes under the other cups: for the drama the best one is among them if possible */
        function otherOutcomes() {
            const rest = data.outcomes.filter((_, i) => i !== data.outcome);
            if (!rest.length) return [data.outcomes[data.outcome], data.outcomes[data.outcome]];
            const best = rest.reduce((a, b) => (b.factor < a.factor ? b : a));
            const second = Casino.shuffle(rest.filter((o) => o !== best))[0] || best;
            return Casino.shuffle([best, second]);
        }

        async function shuffleCups() {
            const slots = [0, 1, 2];   // slot of every box
            const swaps = 13;
            for (let n = 0; n < swaps; n++) {
                const a = Math.floor(Math.random() * 3);
                const b = (a + 1 + Math.floor(Math.random() * 2)) % 3;
                const boxA = boxes.find((_, k) => slots[k] === a);
                const boxB = boxes.find((_, k) => slots[k] === b);
                const duration = 560 - n * 25;
                /* the cup behind goes over the top, the one in front below */
                const move = (box, from, to, up) => box.animate([
                    { transform: 'none' },
                    { transform: `translateX(${(X[to] - X[from]) / 2}px) translateY(${up ? -70 : 50}px) scale(${up ? 0.92 : 1.08})` },
                    { transform: `translateX(${X[to] - X[from]}px)` },
                ], { duration, easing: 'ease-in-out', fill: 'forwards' });
                boxA.style.zIndex = 1;
                boxB.style.zIndex = 3;
                Casino.sfx.whoosh();
                const ka = boxes.indexOf(boxA);
                const kb = boxes.indexOf(boxB);
                const done = [move(boxA, a, b, true).finished, move(boxB, b, a, false).finished];
                await Promise.all(done);
                /* settle at the new place without an animation running on top */
                [[boxA, b], [boxB, a]].forEach(([box, slot]) => {
                    box.style.left = `${X[slot]}px`;
                    box.getAnimations().forEach((an) => an.cancel());
                });
                slots[ka] = b;
                slots[kb] = a;
            }
            boxes.forEach((b) => { b.style.zIndex = ''; });
        }

        (async () => {
            await Casino.sleep(1200);
            hint.textContent = 'Gut aufpassen …';
            await shuffleCups();
            hint.textContent = 'Wähle einen Becher!';
            hint.classList.add('flicker');
            boxes.forEach((b) => b.classList.add('choosable'));
            let picked = false;
            const pick = async (box) => {
                if (picked) return;
                picked = true;
                hint.textContent = '';
                boxes.forEach((b) => b.classList.remove('choosable'));
                fill(box, data.outcomes[data.outcome]);
                box.querySelector('.token').classList.add('picked');
                box.classList.add('lift');
                Casino.sfx.whoosh();
                await Casino.sleep(800);
                Casino.sfx.ding();
                await Casino.sleep(900);
                const rest = otherOutcomes();
                boxes.filter((b) => b !== box).forEach((b, k) => {
                    fill(b, rest[k]);
                    setTimeout(() => { b.classList.add('lift'); Casino.sfx.whoosh(); }, k * 350);
                });
                finish(data, 1900);
            };
            boxes.forEach((b) => b.addEventListener('pointerdown', () => pick(b)));
            setTimeout(() => pick(boxes[Math.floor(Math.random() * 3)]), AUTO_PLAY);
        })();
    }

    const GAMES = {
        wheel: ['Glücksrad', wheel],
        slots: ['Einarmiger Bandit', slots],
        scratch: ['Rubbellos', scratch],
        cups: ['Hütchenspiel', cups],
    };
    return {
        start(data) {
            const [title, game] = GAMES[data.game] || GAMES.wheel;
            document.getElementById('title').textContent = title;
            game(document.getElementById('game'), data);
        },
    };
})();
