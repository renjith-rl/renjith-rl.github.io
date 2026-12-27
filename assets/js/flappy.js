/* Flappy-style mini game in the footer band.
   The canvas is transparent, so the footer photo doubles as the sky.
   The bird is a filled Twitter-style silhouette with a beating wing; pipes
   are solid paper-white with film-sprocket holes, and some turn coral and
   move once a few have been cleared. Tap / click / Space flaps; Esc quits.

   Performance notes (keep it smooth on phones and 120Hz laptops):
   - pipes, bird body and wing are baked once into offscreen bitmaps on
     resize; a frame is just clearRect + a few drawImage calls;
   - the loop only runs while something actually moves: the idle screen is
     one static frame (no rAF at all until the player taps), play draws at
     most once per ~10ms (120Hz screens get 60fps, 144Hz gets ~72fps), and
     the loop stops once the bird settles on the game-over screen or when
     the footer is off-screen;
   - canvas backing pixels are capped by a budget so 2x HiDPI laptops do not
     pay double fill rate for a footer toy. */
(() => {
  const root = document.querySelector('[data-game]');
  if (!root) return;
  const canvas = root.querySelector('.game__canvas');
  const ctx = canvas && canvas.getContext('2d');
  if (!ctx) return;

  const titleEl = document.querySelector('[data-game-title]');
  const hintEl = root.querySelector('.game__hint');
  const overEl = root.querySelector('.game__over');
  const finalEl = root.querySelector('[data-game-final]');
  const bestEl = root.querySelector('[data-game-best]');

  const BEST_KEY = 'renjith-flappy-best';
  const CREAM = '#f7efe5';
  const WING = '#e9d7c6';
  const HALO = 'rgba(14, 9, 7, 0.55)';
  const INK = 'rgba(22, 13, 10, 0.84)';
  const SPARK = '#f69e80';
  const PUFF = '#fbf5ee';
  const DARK = '#0e0a08';
  const COOL = { body: '#f0e3d5', cap: '#fdf8f2', sheen: 'rgba(255, 255, 255, 0.45)' };
  const HOT = { body: '#ee8a6b', cap: '#f8b199', sheen: 'rgba(255, 232, 220, 0.36)' };
  const TAU = Math.PI * 2;
  const TITLE = 'Let\u2019s play a game.';
  const INTRO_DUR = 0.56;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Frame pacing. PLAY_STEP skips frames on high-refresh displays without
  // ever dropping a 60Hz frame (60Hz frame = 16.7ms).
  const PLAY_STEP = 9.5;
  const MAX_FRAME_DT = 0.05;
  const PIXEL_BUDGET = 1e6;

  // Twitter-style bird silhouette (24 x 24 units), filled cream.
  const BIRD_PATH = new Path2D('M23.953 4.57a10 10 0 01-2.825.775 4.958 4.958 0 002.163-2.723c-.951.555-2.005.959-3.127 1.184a4.92 4.92 0 00-8.384 4.482C7.69 8.095 4.067 6.13 1.64 3.162a4.822 4.822 0 00-.666 2.475c0 1.71.87 3.213 2.188 4.096a4.904 4.904 0 01-2.228-.616v.06a4.923 4.923 0 003.946 4.827 4.996 4.996 0 01-2.212.085 4.936 4.936 0 004.604 3.417 9.867 9.867 0 01-6.102 2.105c-.39 0-.779-.023-1.17-.067a13.995 13.995 0 007.557 2.209c9.053 0 13.998-7.496 13.998-13.985 0-.21 0-.42-.015-.63A9.935 9.935 0 0024 4.59z');

  let best = 0;
  try { best = Math.max(0, parseInt(localStorage.getItem(BEST_KEY), 10) || 0); } catch (e) { /* private mode */ }

  let W = 0, H = 0, dpr = 1, k = 1;
  let gap = 120, pipeW = 56, rimW = 64, capW = 78, capH = 15, rimH = 7, spacing = 320;
  let baseSpeed = 240, speed = 240, gravity = 1800, flapV = -480, maxFall = 680, radius = 12.5;
  const PIPE_PAD_X = 8, PIPE_PAD_Y = 8; // scaled by k; room for the halo around caps

  let state = 'idle'; // idle | intro | play | dead
  let bird = { x: 0, y: 0, vy: 0, rot: 0, scale: 1, beat: 0, pop: 0, wing: 0 };
  let introT = 0, introFrom = { x: 0, y: 0, s: 1 };
  let pipes = [];
  let parts = [];
  let sprites = null;
  let score = 0;
  let last = 0, deadAt = 0, overShown = false;
  let raf = 0;
  // If IntersectionObserver is unavailable, assume visible; otherwise wait for it.
  let visible = !('IntersectionObserver' in window);
  // The game is only built once the footer comes within 320px of the viewport.
  // Until then no canvas pixels are allocated and no sprites are baked.
  let near = !('IntersectionObserver' in window);

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const rand = (a, b) => a + Math.random() * (b - a);
  const lerp = (a, b, p) => a + (b - a) * p;
  const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

  function saveBest() {
    if (score > best) {
      best = score;
      try { localStorage.setItem(BEST_KEY, String(best)); } catch (e) { /* ignore */ }
    }
  }

  /* ------------------------------ state ------------------------------ */

  function setTitle(text, bump) {
    if (!titleEl) return;
    if (titleEl.textContent !== text) titleEl.textContent = text;
    if (bump && !reduceMotion.matches && typeof titleEl.animate === 'function') {
      titleEl.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.06)', offset: 0.4 }, { transform: 'scale(1)' }],
        { duration: 320, easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)' }
      );
    }
  }

  function setState(next) {
    state = next;
    root.classList.toggle('is-idle', next === 'idle');
    root.classList.toggle('is-intro', next === 'intro');
    root.classList.toggle('is-play', next === 'play');
    root.classList.toggle('is-dead', next === 'dead');

    if (next === 'idle') {
      hintEl.textContent = 'Tap to play';
      hintEl.hidden = false;
      setTitle(TITLE, false);
    } else {
      hintEl.hidden = true;
    }
    if (next !== 'dead') {
      overEl.hidden = true;
      overShown = false;
    }
  }

  function idleY() { return H * (H < 230 ? 0.39 : 0.45); }
  function bigScale() { return 2.7; }

  function toIdle() {
    setState('idle');
    score = 0;
    pipes = [];
    parts = [];
    introT = 0;
    bird = { x: W / 2, y: idleY(), vy: 0, rot: 0, scale: bigScale(), beat: 0, pop: 0, wing: 0 };
    draw();
  }

  function startIntro() {
    setState('intro');
    score = 0;
    speed = baseSpeed;
    parts = [];
    pipes = [];
    introT = 0;
    introFrom = { x: W / 2, y: idleY(), s: bigScale() };
    bird = { x: introFrom.x, y: introFrom.y, vy: 0, rot: 0, scale: introFrom.s, beat: 1, pop: 0, wing: 0 };
    setTitle('Score 0', false);
    const entry = W + 70 * k;
    spawnPipe(entry, false);
    spawnPipe(entry + spacing, false);
    draw();
    startLoop();
  }

  function flap() {
    bird.vy = flapV;
    bird.beat = 1;
    bird.pop = 1;
    bird.rot = Math.min(bird.rot, -0.46);
    bird.wing = Math.PI * 0.5; // wing snaps up, then beats fast
    if (!reduceMotion.matches) {
      const s = 2.1 * k * bird.scale;
      for (let i = 0; i < 4; i++) {
        parts.push({
          kind: 'puff',
          x: bird.x - 9 * s + rand(-3, 2) * s,
          y: bird.y + 6 * s + rand(-1, 3) * s,
          vx: -rand(50, 120) * k,
          vy: rand(15, 70) * k,
          life: 1,
          max: rand(0.3, 0.45)
        });
      }
    }
  }

  function die(now) {
    saveBest();
    setState('dead');
    setTitle('Game over', !reduceMotion.matches);
    deadAt = now;
    bird.vy = -230 * k;
  }

  function showOver() {
    overShown = true;
    finalEl.textContent = String(score);
    bestEl.textContent = String(best);
    overEl.hidden = false;
  }

  /* ----------------------------- geometry ---------------------------- */

  function birdX() { return clamp(W * 0.24, 76, 250); }

  function computeSizes() {
    k = clamp(H / 300, 0.7, 1.1);
    pipeW = 56 * k;
    rimW = pipeW + 8 * k;
    capW = pipeW + 22 * k;
    capH = 15 * k;
    rimH = 7 * k;
    gap = clamp(H * 0.44, 60, 152 * k);
    spacing = clamp(W * 0.38, 215 * k, 390 * k);
    baseSpeed = clamp(W * 0.26, 170 * k, 290 * k);
    gravity = 1800 * k;
    flapV = -480 * k;
    maxFall = 680 * k;
    radius = 13 * k;
  }

  function spawnPipe(x, allowSpecial) {
    // Leave room for some pipe body above the top gap and below the bottom gap.
    const lo = gap / 2 + capH + rimH + Math.max(24 * k, H * 0.1);
    const hi = H - lo;
    const prev = pipes[pipes.length - 1];
    const base = prev ? clamp(prev.baseY + rand(-0.32, 0.32) * H, lo, hi) : rand(lo, hi);
    const p = {
      x, lo, hi, baseY: base, gapY: base, passed: false,
      mode: 'still', amp: 0, w: 0, ph: 0, tm: 0, vy: 0
    };

    // After the first few pipes, some start moving: swaying up and down or
    // drifting through the lane. They turn coral so they read as trouble.
    if (allowSpecial && score >= 2 && Math.random() < Math.min(0.42, 0.16 + score * 0.025)) {
      const room = (hi - lo) / 2;
      if (room > 6 * k) {
        if (Math.random() < 0.55) {
          p.mode = 'sway';
          p.amp = rand(0.35, 0.7) * room;
          p.w = rand(1.4, 2.1);
          p.ph = rand(0, TAU);
        } else {
          p.mode = 'drift';
          p.vy = (Math.random() < 0.65 ? 1 : -1) * rand(34, 52) * k;
        }
      }
    }
    pipes.push(p);
  }

  function circleHitsRect(cx, cy, r, x0, y0, x1, y1) {
    const nx = clamp(cx, x0, x1);
    const ny = clamp(cy, y0, y1);
    const dx = cx - nx, dy = cy - ny;
    return dx * dx + dy * dy < r * r;
  }

  /* ----------------------------- sprites ----------------------------- */
  /* Pipes, bird body and wing never change shape, only position / rotation /
     scale, so each is painted once into an offscreen bitmap per resize. */

  function makeCanvas(wPx, hPx) {
    if (typeof OffscreenCanvas === 'function') {
      const c = new OffscreenCanvas(wPx, hPx);
      const g = c.getContext('2d');
      if (g) return { c, g };
    }
    const c = document.createElement('canvas');
    c.width = wPx;
    c.height = hPx;
    return { c, g: c.getContext('2d') };
  }

  function freeze(surface) {
    // An ImageBitmap is a finished image the compositor can draw directly.
    if (typeof surface.c.transferToImageBitmap === 'function') {
      try { return surface.c.transferToImageBitmap(); } catch (e) { /* fall through */ }
    }
    return surface.c;
  }

  function releaseSprites() {
    if (!sprites) return;
    for (const key in sprites) {
      const s = sprites[key];
      if (s && typeof s.close === 'function') s.close();
    }
    sprites = null;
  }

  function traceRectOn(g, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    g.moveTo(x + rr, y);
    g.lineTo(x + w - rr, y);
    if (rr) g.quadraticCurveTo(x + w, y, x + w, y + rr);
    g.lineTo(x + w, y + h - rr);
    if (rr) g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    g.lineTo(x + rr, y + h);
    if (rr) g.quadraticCurveTo(x, y + h, x, y + h - rr);
    g.lineTo(x, y + rr);
    if (rr) g.quadraticCurveTo(x, y, x + rr, y);
    g.closePath();
  }

  function bakePipeHalf(col, isTop) {
    const padX = PIPE_PAD_X * k, padY = PIPE_PAD_Y * k;
    const wCss = capW + padX * 2;
    const hCss = H + padY;
    const wPx = Math.ceil(wCss * dpr);
    const hPx = Math.ceil(hCss * dpr);
    const surf = makeCanvas(wPx, hPx);
    const g = surf.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = padX + capW / 2;
    const lw = 2 * k;
    const x0 = cx - pipeW / 2, x1 = cx + pipeW / 2;
    const n0 = cx - rimW / 2, n1 = cx + rimW / 2;
    const c0 = cx - capW / 2, c1 = cx + capW / 2;
    const rad = 2.6 * k;
    const m = 29; // runs past the canvas edge on purpose; the canvas clips it
    const holeW = 7.5 * k, holeH = 9.5 * k, holeStep = 19 * k, holeR = 2 * k;

    let pieces, holes, bodyY0, bodyY1, holeFrom, holeTo, holeDir;
    if (isTop) {
      // cap bottom sits at y = H
      const capTop = H - capH;
      const neckTop = capTop - rimH;
      pieces = [
        [x0, -m, x1, neckTop, rad * 0.6, false],
        [n0, neckTop, n1, capTop, 0, true],
        [c0, capTop, c1, H, rad, true]
      ];
      bodyY0 = -m; bodyY1 = neckTop;
      holeFrom = neckTop - 8 * k - holeH / 2; holeTo = -holeStep; holeDir = -holeStep;
    } else {
      // cap top sits at y = 0; canvas has padY of room above it
      g.translate(0, padY);
      const neckBot = capH + rimH;
      pieces = [
        [c0, 0, c1, capH, rad, true],
        [n0, capH, n1, neckBot, 0, true],
        [x0, neckBot, x1, H + m, rad * 0.6, false]
      ];
      bodyY0 = neckBot; bodyY1 = H + m;
      holeFrom = neckBot + 8 * k + holeH / 2; holeTo = H + holeStep; holeDir = holeStep;
    }

    // 1. dark halo around the whole silhouette
    g.beginPath();
    for (const p of pieces) traceRectOn(g, p[0], p[1], p[2] - p[0], p[3] - p[1], p[4]);
    g.strokeStyle = HALO;
    g.lineWidth = lw + 6 * k;
    g.lineJoin = 'round';
    g.stroke();

    // 2. solid fill: body tone, then lighter caps
    g.beginPath();
    for (const p of pieces) traceRectOn(g, p[0], p[1], p[2] - p[0], p[3] - p[1], p[4]);
    g.fillStyle = col.body;
    g.fill();
    g.beginPath();
    for (const p of pieces) if (p[5]) traceRectOn(g, p[0], p[1], p[2] - p[0], p[3] - p[1], p[4]);
    g.fillStyle = col.cap;
    g.fill();

    // 3. soft sheen down the left of the pipe body
    g.save();
    g.beginPath();
    traceRectOn(g, x0, bodyY0, pipeW, bodyY1 - bodyY0, 0);
    g.clip();
    g.fillStyle = col.sheen;
    g.fillRect(x0 + pipeW * 0.14, -m, pipeW * 0.2, H + m * 2);
    g.restore();

    // 4. ink outlines
    g.strokeStyle = INK;
    g.lineWidth = lw;
    g.lineJoin = 'round';
    for (const p of pieces) {
      g.beginPath();
      traceRectOn(g, p[0], p[1], p[2] - p[0], p[3] - p[1], p[4]);
      g.stroke();
    }

    // 5. sprocket perforations punched through the body (the photo shows through)
    holes = [];
    for (let yc = holeFrom; holeDir < 0 ? yc > holeTo : yc < holeTo; yc += holeDir) {
      holes.push(yc);
    }
    g.beginPath();
    for (const yc of holes) traceRectOn(g, cx - holeW / 2, yc - holeH / 2, holeW, holeH, holeR);
    g.fillStyle = '#000';
    g.globalCompositeOperation = 'destination-out';
    g.fill();
    g.globalCompositeOperation = 'source-over';

    g.beginPath();
    for (const yc of holes) traceRectOn(g, cx - holeW / 2, yc - holeH / 2, holeW, holeH, holeR);
    g.strokeStyle = INK;
    g.lineWidth = 1.15 * k;
    g.stroke();

    return freeze(surf);
  }

  function traceWingOn(g) {
    g.beginPath();
    g.moveTo(3.0, 2.4);
    g.quadraticCurveTo(-2.6, 1.4, -6.4, -1.8);
    g.quadraticCurveTo(-9.4, -4.2, -9.0, -6.6);
    g.quadraticCurveTo(-5.6, -7.2, -1.6, -4.2);
    g.quadraticCurveTo(0.4, -2.4, 2.4, -1.2);
    g.closePath();
  }

  // The wing sprite is 26 x 26 units with the pivot (10.8, 10.6) at its centre.
  function bakeWing(sCss) {
    const box = 26;
    const px = Math.ceil(box * sCss * dpr);
    const surf = makeCanvas(px, px);
    const g = surf.g;
    // unit space, pivot at the middle of the bitmap
    g.setTransform(sCss * dpr, 0, 0, sCss * dpr, (box / 2) * sCss * dpr, (box / 2) * sCss * dpr);
    traceWingOn(g);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.strokeStyle = HALO;
    g.lineWidth = 1 + 5.5 / sCss;
    g.stroke();
    g.fillStyle = WING;
    g.fill();
    g.strokeStyle = INK;
    g.lineWidth = Math.max(1.1 / sCss, 0.52);
    g.stroke();
    return freeze(surf);
  }

  // The body sprite is 30 x 30 units: the 24-unit icon with a 3-unit margin
  // (room for the 8.3px halo even on the smallest k).
  function bakeBody(sCss) {
    const box = 30;
    const px = Math.ceil(box * sCss * dpr);
    const surf = makeCanvas(px, px);
    const g = surf.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.scale(sCss, sCss);
    g.translate(3, 3);
    g.lineJoin = 'round';
    g.strokeStyle = HALO;
    g.lineWidth = 8.3 / sCss;
    g.stroke(BIRD_PATH);
    g.fillStyle = CREAM;
    g.fill(BIRD_PATH);
    g.lineWidth = Math.max(1.3 / sCss, 0.6);
    g.strokeStyle = INK;
    g.stroke(BIRD_PATH);
    return freeze(surf);
  }

  function buildSprites() {
    releaseSprites();
    const sSmall = 2.1 * k;
    sprites = {
      coolTop: bakePipeHalf(COOL, true),
      coolBot: bakePipeHalf(COOL, false),
      hotTop: bakePipeHalf(HOT, true),
      hotBot: bakePipeHalf(HOT, false),
      bodySmall: bakeBody(sSmall),
      bodyBig: bakeBody(sSmall * bigScale()),
      wingSmall: bakeWing(sSmall),
      wingBig: bakeWing(sSmall * bigScale())
    };
  }

  /* ------------------------------ update ----------------------------- */

  function update(dt, now) {
    if (bird.beat > 0) bird.beat = Math.max(0, bird.beat - dt / 0.26);
    if (bird.pop > 0) bird.pop = Math.max(0, bird.pop - dt / 0.16);
    if (!reduceMotion.matches) bird.wing += dt * (16 + 22 * bird.beat);

    if (parts.length) {
      let n = 0;
      for (let i = 0; i < parts.length; i++) {
        const q = parts[i];
        const g = q.kind === 'puff' ? 60 : 340;
        q.x += q.vx * dt;
        q.y += q.vy * dt;
        q.vy += g * k * dt;
        q.life -= dt / q.max;
        if (q.life > 0) parts[n++] = q;
      }
      parts.length = n;
    }

    if (state === 'idle') return; // one static frame; nothing to update

    if (state === 'intro') {
      // Big bird in the middle shrinks and swoops into its flying spot.
      introT += dt;
      const p = clamp(introT / INTRO_DUR, 0, 1);
      const e = easeInOut(p);
      bird.x = lerp(introFrom.x, birdX(), e);
      bird.y = lerp(introFrom.y, H * 0.45, e) - Math.sin(p * Math.PI) * H * 0.24;
      bird.scale = lerp(introFrom.s, 1, e);
      bird.rot = -Math.sin(p * Math.PI) * 0.5;
      if (p >= 1) {
        bird.x = birdX();
        bird.y = H * 0.45;
        bird.scale = 1;
        bird.rot = 0;
        bird.vy = 0;
        setState('play');
        flap();
      }
      return;
    }

    if (state === 'play') {
      speed = Math.min(baseSpeed * 1.55, baseSpeed + score * 6 * k);
      bird.vy = Math.min(bird.vy + gravity * dt, maxFall);
      bird.y += bird.vy * dt;
      bird.rot += (clamp(bird.vy / (560 * k), -0.55, 1.15) - bird.rot) * Math.min(1, dt * 14);

      // ceiling: bonk, don't die
      if (bird.y < radius) {
        bird.y = radius;
        if (bird.vy < 0) bird.vy = 0;
      }

      for (let i = 0; i < pipes.length; i++) {
        const p = pipes[i];
        p.x -= speed * dt;
        if (p.mode === 'sway') {
          p.tm += dt;
          p.gapY = clamp(p.baseY + Math.sin(p.ph + p.tm * p.w) * p.amp, p.lo, p.hi);
        } else if (p.mode === 'drift') {
          p.gapY += p.vy * dt;
          if (p.gapY < p.lo) { p.gapY = p.lo; p.vy = Math.abs(p.vy); }
          else if (p.gapY > p.hi) { p.gapY = p.hi; p.vy = -Math.abs(p.vy); }
        }
      }

      const entry = W + 70 * k;
      const tail = pipes[pipes.length - 1];
      if (tail && tail.x <= entry - spacing + 0.5) spawnPipe(entry, true);

      for (let i = 0; i < pipes.length; i++) {
        const p = pipes[i];
        if (!p.passed && p.x + pipeW / 2 < bird.x - radius * 0.3) {
          p.passed = true;
          score += 1;
          setTitle('Score ' + score, true);
          if (!reduceMotion.matches) {
            for (let j = 0; j < 7; j++) {
              const a = rand(-0.65, 0.65);
              const v = rand(80, 190) * k;
              parts.push({
                kind: 'spark',
                x: bird.x + 20 * k, y: bird.y,
                vx: Math.cos(a) * v, vy: Math.sin(a) * v - 20 * k,
                life: 1, max: rand(0.32, 0.5)
              });
            }
          }
        }
      }
      while (pipes.length && pipes[0].x < -capW) pipes.shift();

      // ground
      if (bird.y + radius >= H - 2) {
        bird.y = H - 2 - radius;
        die(now);
        return;
      }
      // pipes
      for (let i = 0; i < pipes.length; i++) {
        const p = pipes[i];
        const x0 = p.x - pipeW / 2, x1 = p.x + pipeW / 2;
        if (bird.x + radius < x0 || bird.x - radius > x1) continue;
        const top = p.gapY - gap / 2;
        const bottom = p.gapY + gap / 2;
        if (circleHitsRect(bird.x, bird.y, radius, x0, -1000, x1, top) ||
            circleHitsRect(bird.x, bird.y, radius, x0, bottom, x1, H + 1000)) {
          die(now);
          return;
        }
      }
      return;
    }

    if (state === 'dead') {
      bird.vy = Math.min(bird.vy + gravity * dt, maxFall * 1.2);
      bird.y += bird.vy * dt;
      bird.rot += (1.3 - bird.rot) * Math.min(1, dt * 9);
      const floor = H - 11 * k;
      if (bird.y >= floor) {
        bird.y = floor;
        bird.vy = 0;
        bird.rot = 1.3;
      }
      if (!overShown && now - deadAt > 430) showOver();
    }
  }

  /* ------------------------------- draw ------------------------------ */

  // Direct-path bird drawing, used for the 0.56s intro swoop (where the bird
  // changes size every frame) and as a fallback if sprites failed to bake.
  function drawBirdLive(s, wingAng, liveBeat) {
    const beatAmp = liveBeat ? 0.92 + 0.36 * Math.sin(bird.wing + 0.6) : 1;
    ctx.save();
    ctx.translate(10.8, 10.6);
    ctx.rotate(wingAng * beatAmp);
    traceWingOn(ctx);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 1 + 5.5 / s;
    ctx.stroke();
    ctx.fillStyle = WING;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1.1 / s, 0.52);
    ctx.stroke();
    ctx.restore();

    ctx.lineJoin = 'round';
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 1.3 / s + 7 / s;
    ctx.stroke(BIRD_PATH);
    ctx.fillStyle = CREAM;
    ctx.fill(BIRD_PATH);
    ctx.lineWidth = Math.max(1.3 / s, 0.6);
    ctx.strokeStyle = INK;
    ctx.stroke(BIRD_PATH);
  }

  function drawBird() {
    const s = 2.1 * k * bird.scale;
    const sq = bird.pop;
    let wingAng;
    let liveBeat = false;

    if (state === 'dead') {
      wingAng = -0.5;
    } else if (state === 'idle') {
      wingAng = 0.02; // same pose the intro swoop starts from
    } else {
      wingAng = 0.02 + 0.68 * Math.sin(bird.wing);
      if (state === 'play') {
        wingAng -= clamp(bird.vy / maxFall, 0, 1) * 0.16;
        liveBeat = true;
      }
    }

    ctx.save();
    ctx.translate(bird.x, bird.y - (state === 'play' || state === 'intro' ? bird.beat * 7 * k : 0));
    ctx.rotate(bird.rot);
    ctx.scale(1 - 0.12 * sq, 1 + 0.17 * sq);
    ctx.scale(s, s);
    ctx.translate(-12, -12.3);

    if (sprites && state !== 'intro') {
      const big = bird.scale > 1.6;
      const beatAmp = liveBeat ? 0.92 + 0.36 * Math.sin(bird.wing + 0.6) : 1;
      ctx.save();
      ctx.translate(10.8, 10.6);
      ctx.rotate(wingAng * beatAmp);
      ctx.drawImage(big ? sprites.wingBig : sprites.wingSmall, -13, -13, 26, 26);
      ctx.restore();
      ctx.drawImage(big ? sprites.bodyBig : sprites.bodySmall, -3, -3, 30, 30);
    } else {
      drawBirdLive(s, wingAng, liveBeat);
    }

    ctx.restore();
  }

  function drawPipe(p) {
    if (!sprites) return;
    const top = p.mode === 'still' ? sprites.coolTop : sprites.hotTop;
    const bot = p.mode === 'still' ? sprites.coolBot : sprites.hotBot;
    const dx = p.x - (capW / 2 + PIPE_PAD_X * k);
    const dw = capW + PIPE_PAD_X * k * 2;
    if (dx > W || dx + dw < 0) return; // parked off-screen or already past
    const dh = H + PIPE_PAD_Y * k;
    const gy = p.gapY;
    // explicit dest size: bitmap pixels are dpr-scaled, ctx units are CSS px
    ctx.drawImage(top, dx, gy - gap / 2 - H, dw, dh);
    ctx.drawImage(bot, dx, gy + gap / 2 - PIPE_PAD_Y * k, dw, dh);
  }

  function drawParts() {
    if (!parts.length) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < parts.length; i++) {
      const q = parts[i];
      const a = clamp(q.life, 0, 1);
      const burst = q.kind === 'spark';
      const tailX = q.x - q.vx * (burst ? 0.04 : 0.05);
      const tailY = q.y - q.vy * (burst ? 0.04 : 0.05);
      ctx.beginPath();
      ctx.moveTo(q.x, q.y);
      ctx.lineTo(tailX, tailY);
      // dark backing keeps the streak legible on bright petals
      ctx.globalAlpha = 0.45 * a;
      ctx.strokeStyle = DARK;
      ctx.lineWidth = (burst ? 5.6 : 7) * k * (0.6 + 0.4 * a);
      ctx.stroke();
      ctx.globalAlpha = a * (burst ? 1 : 0.97);
      ctx.strokeStyle = burst ? SPARK : PUFF;
      ctx.lineWidth = (burst ? 2.6 : 3.4) * k * (0.6 + 0.4 * a);
      ctx.stroke();
    }
    ctx.restore();
  }

  function draw() {
    if (!W || !H) return;
    // +1 covers the sub-pixel edge when dpr is fractional.
    ctx.clearRect(0, 0, W + 1, H + 1);
    for (let i = 0; i < pipes.length; i++) drawPipe(pipes[i]);
    drawParts();
    drawBird();
  }

  /* ------------------------------- loop ------------------------------ */

  // Idle is a single static frame. Once the game-over overlay is up and the
  // bird has come to rest there is nothing left to animate either.
  function isStill() {
    if (state === 'idle') return true;
    if (state === 'dead') return overShown && bird.vy === 0 && bird.rot === 1.3 && !parts.length;
    return false;
  }

  function tick(now) {
    raf = 0;
    if (!visible) { last = 0; return; }
    if (!last) last = now;
    const elapsed = now - last;
    if (elapsed > 0) {
      if (elapsed < PLAY_STEP) {
        raf = requestAnimationFrame(tick);
        return;
      }
      last = now;
    }
    let dt = elapsed > 0 ? elapsed / 1000 : 0;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;

    update(dt, now);
    draw();

    if (isStill()) return;
    raf = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (raf || !visible) return;
    if (isStill()) { draw(); return; }
    last = 0;
    raf = requestAnimationFrame(tick);
  }

  /* ------------------------------ input ------------------------------ */

  function act() {
    if (!W || !H) return;
    if (state === 'idle') {
      startIntro();
    } else if (state === 'dead' && performance.now() - deadAt > 650) {
      startIntro();
    }
  }

  // Keep taps on the game from bubbling up to page-level "first gesture"
  // handlers: the hero film would otherwise start decoding off-screen while
  // the visitor is down here playing.
  root.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });

  root.addEventListener('pointerdown', (e) => {
    if (state !== 'play') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    flap();
  });

  root.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state === 'play' || state === 'intro') return;
    act();
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (e.repeat) return;
      if (state === 'play') flap();
      else act();
    } else if (e.key === 'Escape') {
      if (state !== 'idle') toIdle();
    }
  });

  /* --------------------------- size / visibility --------------------- */

  function pixelRatio(w, h) {
    const base = Math.min(window.devicePixelRatio || 1, 2);
    return Math.max(1, Math.min(base, Math.sqrt(PIXEL_BUDGET / (w * h))));
  }

  function resize() {
    if (!near) return;
    const rect = root.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w < 20 || h < 20) return;
    const ratio = pixelRatio(w, h);
    if (w === W && h === H && ratio === dpr) return;
    if (state === 'play' || state === 'intro') saveBest();
    W = w;
    H = h;
    dpr = ratio;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    computeSizes();
    buildSprites();
    toIdle();
  }

  // Leaving the neighbourhood: drop the baked sprites and the canvas backing
  // store so the game holds no memory while the visitor is elsewhere.
  function teardown() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    last = 0;
    if (state === 'play' || state === 'intro') saveBest();
    setState('idle');
    score = 0;
    pipes = [];
    parts = [];
    introT = 0;
    releaseSprites();
    W = 0;
    H = 0;
    dpr = 1;
    canvas.width = 0;
    canvas.height = 0;
  }

  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => { if (near) resize(); });
    ro.observe(root);
  } else {
    window.addEventListener('resize', () => { if (near) resize(); });
  }

  if ('IntersectionObserver' in window) {
    // Build the game only when the footer is close, and free it again once it
    // is far away.
    const nearIO = new IntersectionObserver((entries) => {
      const isNear = entries[0].isIntersecting;
      if (isNear === near) return;
      near = isNear;
      if (near) {
        resize();
        if (visible) startLoop();
      } else {
        teardown();
      }
    }, { rootMargin: '320px 0px' });
    nearIO.observe(root);

    const io = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      if (!near) return;
      if (visible) {
        startLoop();
      } else {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        last = 0;
        if (state !== 'idle') {
          if (state === 'play' || state === 'intro') saveBest();
          toIdle();
        }
      }
    }, { threshold: 0.12 });
    io.observe(root);
  }

  if (reduceMotion.addEventListener) {
    reduceMotion.addEventListener('change', () => {
      if (near && state === 'idle') draw();
    });
  }

  // Without IntersectionObserver the game starts ready; otherwise nearIO
  // calls resize() as soon as the footer comes within reach.
  if (near) resize();
})();
