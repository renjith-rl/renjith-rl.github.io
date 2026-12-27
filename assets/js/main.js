(() => {
  const hero = document.querySelector('.hero');
  const video = document.querySelector('.hero__video');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const phone = window.matchMedia('(max-width: 560px) and (orientation: portrait)');
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const lightData = () => !!(conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '')));

  if (video && hero) {

    // The film is one closed cycle: its last frame flows straight into its
    // first. A native loop still hitches each time round, because the element
    // has to seek the decoder back to the start and wait on the first frame.
    // Two copies of the film take turns instead. One plays while the other
    // waits, paused on frame 0 with its first frame decoded. The waiting copy
    // starts rolling just before the playing one reaches its last frame, and
    // at the wrap they are switched in a single frame: no seek stall, no fade.
    const LEAD = 0.015; // seconds between starting the standby and the wrap
    const NEAR_END = 0.14; // seconds left when the wrap gets scheduled
    const hasFrameCallback = typeof video.requestVideoFrameCallback === 'function';

    // Phones in portrait get a portrait-cut copy of the same film, so the
    // decoder never scales a landscape frame just to crop most of it away.
    const sourceFor = () => (phone.matches && video.dataset.srcMobile) || video.dataset.src || '';

    video.loop = false;

    let active = video;
    let standby = null;
    let loadedSrc = '';
    let wantsPlay = false;
    let standbyReady = false;
    let armed = false;
    let standbyTimer = 0;
    let armTimer = 0;
    let swapTimer = 0;
    let pollTimer = 0;
    let inView = !('IntersectionObserver' in window);

    const attempt = (el) => {
      if (!el) return Promise.resolve();
      try {
        const result = el.play();
        return result && typeof result.then === 'function' ? result : Promise.resolve();
      } catch (error) {
        return Promise.resolve();
      }
    };

    const canStandby = () => !!standby && standbyReady && standby.readyState >= 2 && !standby.seeking;

    const clearTimers = () => {
      if (armTimer) { clearTimeout(armTimer); armTimer = 0; }
      if (swapTimer) { clearTimeout(swapTimer); swapTimer = 0; }
    };

    const stopExtra = (el) => {
      if (!el || el === video) return;
      el.pause();
      el.removeAttribute('src');
      el.load();
      el.remove();
    };

    // Back to the single original element, frame 0, with no timers running.
    const resetCopies = () => {
      clearTimers();
      if (standbyTimer) { clearTimeout(standbyTimer); standbyTimer = 0; }
      if (standby && standby !== video) stopExtra(standby);
      if (active && active !== video) stopExtra(active);
      standby = null;
      active = video;
      standbyReady = false;
      armed = false;
      video.classList.remove('is-on');
      video.pause();
      if (video.currentTime > 0.01) video.currentTime = 0;
    };

    // Last resort when no standby is ready: native restart of the active copy.
    const restart = (el) => {
      if (el !== active) return;
      clearTimers();
      armed = false;
      if (standby) {
        // A standby that rolled without taking over must be rewound too.
        standby.pause();
        standbyReady = false;
        standby.currentTime = 0;
      }
      el.currentTime = 0;
      if (wantsPlay) attempt(el).catch(() => {});
    };

    // The wrap: a single-frame cut from the playing copy to the standby copy.
    const swap = () => {
      const from = active;
      const to = standby;
      if (!to || !canStandby()) return false;
      clearTimers();
      armed = false;
      from.classList.remove('is-on');
      from.style.zIndex = '0';
      to.style.zIndex = '2';
      to.classList.add('is-on');
      active = to;
      standby = from;
      standbyReady = false;
      // The standby is already rolling; play() just confirms it.
      attempt(to).catch(() => {});
      // Park the outgoing copy on frame 0 while it is hidden; it becomes the
      // standby for the next wrap.
      from.pause();
      from.currentTime = 0;
      return true;
    };

    const armStandby = (el) => {
      if (!wantsPlay || el !== active || armed || !canStandby()) return;
      armed = true;
      attempt(standby).catch(() => { armed = false; });
    };

    const onEnded = (el) => {
      if (el !== active) return;
      if (!swap()) restart(el);
    };

    const prepareStandby = () => {
      if (standby || reduce.matches || lightData()) return;
      const src = active.currentSrc || loadedSrc;
      if (!src) return;
      const el = document.createElement('video');
      el.className = 'hero__video';
      el.muted = true;
      el.defaultMuted = true;
      el.setAttribute('muted', '');
      el.setAttribute('playsinline', '');
      el.playsInline = true;
      el.setAttribute('aria-hidden', 'true');
      el.disablePictureInPicture = true;
      el.disableRemotePlayback = true;
      el.tabIndex = -1;
      el.loop = false;
      el.preload = 'auto';
      el.style.zIndex = '0';
      el.style.pointerEvents = 'none';
      watch(el);
      el.addEventListener('error', () => {
        if (standby === el) {
          stopExtra(el);
          standby = null;
          standbyReady = false;
          armed = false;
        }
      }, { once: true });
      el.src = src;
      standby = el;
      hero.querySelector('.hero__media').appendChild(el);
    };

    const scheduleStandby = () => {
      if (!wantsPlay || standby || standbyTimer) return;
      standbyTimer = window.setTimeout(() => {
        standbyTimer = 0;
        prepareStandby();
      }, 700);
    };

    const watch = (el) => {
      const parked = () => {
        if (el === standby && el.readyState >= 2 && !el.seeking && el.currentTime < 0.05) {
          standbyReady = true;
        }
      };
      el.addEventListener('loadeddata', parked);
      el.addEventListener('canplay', parked);
      el.addEventListener('seeked', parked);
      el.addEventListener('ended', () => onEnded(el));
      el.addEventListener('playing', () => {
        if (el !== active || !wantsPlay) return;
        el.classList.add('is-on');
        scheduleStandby();
      });

      if (typeof el.requestVideoFrameCallback === 'function') {
        const onFrame = (now, meta) => {
          if (el !== active && el !== standby) return;
          el.requestVideoFrameCallback(onFrame);
          if (el !== active || !wantsPlay || !el.duration) return;
          const remain = el.duration - meta.mediaTime;
          if (remain > NEAR_END) return;
          // Wall-clock moment when the film runs past its final frame.
          const wrapAt = meta.expectedDisplayTime + remain * 1000;
          if (!armed && !armTimer) {
            const delay = wrapAt - LEAD * 1000 - performance.now();
            if (delay <= 0) armStandby(el);
            else armTimer = window.setTimeout(() => { armTimer = 0; armStandby(el); }, delay);
          }
          if (!swapTimer) {
            // Safety net if 'ended' arrives late; cleared by swap().
            swapTimer = window.setTimeout(() => {
              swapTimer = 0;
              if (el === active && wantsPlay && el.currentTime >= el.duration - 0.02) onEnded(el);
            }, Math.max(0, wrapAt + 10 - performance.now()));
          }
        };
        el.requestVideoFrameCallback(onFrame);
      }
    };

    watch(video);
    video.style.zIndex = '2';

    // For browsers without requestVideoFrameCallback: a light poll near the end.
    const poll = () => {
      pollTimer = 0;
      if (!wantsPlay || hasFrameCallback) return;
      if (active.duration && active.duration - active.currentTime <= 0.085) {
        armStandby(active);
      }
      if (wantsPlay) pollTimer = window.setTimeout(poll, 16);
    };

    const applySource = (src) => {
      wantsPlay = false;
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = 0; }
      resetCopies();
      video.removeAttribute('src');
      video.load();
      loadedSrc = '';
      if (!src) return;
      video.preload = 'auto';
      video.src = src;
      video.load();
      loadedSrc = src;
    };

    const start = () => {
      if (reduce.matches || lightData() || !inView || document.hidden) return;
      const want = sourceFor();
      if (!want) return;
      if (loadedSrc !== want) applySource(want);
      wantsPlay = true;
      if (active.ended || (active.duration && active.currentTime >= active.duration - 0.01)) {
        active.currentTime = 0;
      }
      attempt(active).catch(() => {});
      if (!hasFrameCallback && !pollTimer) pollTimer = window.setTimeout(poll, 16);
    };

    // Stop the film while the hero is out of view or the tab is hidden, park
    // on frame 0 and release the standby decoder until it is needed again.
    const pause = () => {
      wantsPlay = false;
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = 0; }
      resetCopies();
    };

    if (reduce.matches) {
      video.pause();
    } else {
      // The film waits until the page has painted, so it never competes with
      // the poster. The still frame holds the hero in the meantime.
      if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 1500 });
      window.addEventListener('load', start, { once: true });

      // Phones and battery savers can hold autoplay until a gesture on the hero.
      hero.addEventListener('touchstart', start, { passive: true, once: true });
      hero.addEventListener('click', start, { once: true });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) pause();
        else if (inView) start();
      });

      if ('IntersectionObserver' in window) {
        inView = false;
        new IntersectionObserver(
          (entries) => entries.forEach((entry) => {
            inView = entry.isIntersecting;
            if (inView && !document.hidden) start();
            else if (!inView) pause();
          }),
          { threshold: 0.01 }
        ).observe(hero);
      } else {
        inView = true;
      }

      if (reduce.addEventListener) {
        reduce.addEventListener('change', () => {
          if (reduce.matches) pause();
          else if (inView) start();
        });
      }

      if (phone.addEventListener) {
        phone.addEventListener('change', () => {
          if (!wantsPlay) return;
          const want = sourceFor();
          if (want === loadedSrc) return;
          applySource(want);
          start();
        });
      }
    }
  }

  // Contact form, posted to Web3Forms (same inbox key as the old site).
  // Inline warnings cover the basics; two hidden traps, a submit timer and a
  // one-minute send limit sit quietly behind them.
  const form = document.getElementById('contactForm');
  if (form) {
    const note = form.querySelector('.form__note');
    const button = form.querySelector('button[type="submit"]');
    const label = button ? button.textContent : '';
    const nameEl = form.querySelector('#cf-name');
    const emailEl = form.querySelector('#cf-email');
    const messageEl = form.querySelector('#cf-message');
    const countEl = form.querySelector('[data-message-count]');
    const decoy = form.querySelector('#cf-website');
    const honey = form.querySelector('input[name="botcheck"]');
    const loadedAt = performance.now();
    const MIN_FILL_MS = 2000;
    const COOLDOWN_MS = 60000;
    const STORE_KEY = 'renjith-contact-sent';
    const TIMEOUT_MS = 15000;

    // Take over validation only when JS runs; without it the browser's own
    // required / type / length checks still guard the form.
    form.noValidate = true;

    let sending = false;
    let lastSentAt = 0;
    try {
      lastSentAt = Number(localStorage.getItem(STORE_KEY)) || 0;
      if (lastSentAt > Date.now()) lastSentAt = 0; // clock moved backwards
    } catch (error) { /* storage blocked: cooldown stays in memory */ }

    const setNote = (message, state) => {
      if (!note) return;
      note.textContent = message;
      note.className = 'form__note' + (state ? ' is-' + state : '');
    };

    const fields = [
      {
        el: nameEl,
        error: form.querySelector('#cf-name-error'),
        validate(value) {
          const v = value.trim();
          if (!v) return 'Enter your name.';
          if (v.length < 2) return 'Your name needs at least 2 characters.';
          return '';
        }
      },
      {
        el: emailEl,
        error: form.querySelector('#cf-email-error'),
        validate(value) {
          const v = value.trim();
          if (!v) return 'Enter your email address so I can reply.';
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Enter a valid email address, like you@example.com.';
          return '';
        }
      },
      {
        el: messageEl,
        error: form.querySelector('#cf-message-error'),
        validate(value) {
          const v = value.trim();
          if (!v) return 'Write a short message.';
          if (v.length < 10) return 'Message is too short — use at least 10 characters.';
          if (v.length > 2000) return 'Message is too long — keep it to 2,000 characters or fewer.';
          return '';
        }
      }
    ].filter((field) => field.el && field.error);

    const setFieldError = (field, message) => {
      const invalid = !!message;
      if (field.error.textContent !== message) field.error.textContent = message;
      field.error.hidden = !invalid;
      if (invalid) field.el.setAttribute('aria-invalid', 'true');
      else field.el.removeAttribute('aria-invalid');
    };

    const clearFieldError = (field) => setFieldError(field, '');

    fields.forEach((field) => {
      let edited = false;
      field.el.addEventListener('input', () => {
        edited = true;
        // Once a field is flagged, re-check as it is edited so the warning
        // clears the moment it is fixed. Untouched fields are never nagged.
        if (field.el.getAttribute('aria-invalid') === 'true') {
          setFieldError(field, field.validate(field.el.value));
        }
      });
      field.el.addEventListener('blur', () => {
        if (!edited && !field.el.value) return;
        setFieldError(field, field.validate(field.el.value));
      });
    });

    const updateCount = () => {
      if (!countEl || !messageEl) return;
      countEl.textContent = messageEl.value.length + ' / 2,000';
    };
    if (messageEl) messageEl.addEventListener('input', updateCount);
    updateCount();

    const accept = (message) => {
      form.reset();
      fields.forEach(clearFieldError);
      updateCount();
      setNote(message, 'ok');
    };

    // Filled decoy, checked botcheck, or a submit faster than a person can
    // read the page: pretend it worked so bots learn nothing.
    const trapped = () =>
      !!(decoy && decoy.value.trim()) ||
      !!(honey && honey.checked) ||
      performance.now() - loadedAt < MIN_FILL_MS;

    const cooldownLeft = () => Math.max(0, COOLDOWN_MS - (Date.now() - lastSentAt));

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (sending) return;

      if (trapped()) {
        accept('Sent. I’ll reply soon.');
        return;
      }

      const left = cooldownLeft();
      if (left > 0) {
        setNote('You just sent a message. Try again in ' + Math.ceil(left / 1000) + 's, or message me on Instagram.', 'err');
        return;
      }

      let firstInvalid = null;
      let invalid = 0;
      fields.forEach((field) => {
        const message = field.validate(field.el.value);
        setFieldError(field, message);
        if (message) {
          invalid += 1;
          if (!firstInvalid) firstInvalid = field.el;
        }
      });
      if (invalid) {
        setNote(
          invalid === 1 ? 'Check the highlighted field and try again.' : 'Check the ' + invalid + ' highlighted fields and try again.',
          'err'
        );
        firstInvalid.focus();
        return;
      }

      sending = true;
      setNote('', '');
      form.setAttribute('aria-busy', 'true');
      if (button) {
        button.disabled = true;
        button.textContent = 'Sending…';
      }

      const body = new FormData(form);
      body.delete('website'); // decoy stays out of the email
      body.set('name', nameEl.value.trim());
      body.set('email', emailEl.value.trim());
      body.set('message', messageEl.value.trim());

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : 0;

      try {
        const response = await fetch(form.action, {
          method: 'POST',
          body,
          headers: { Accept: 'application/json' },
          signal: controller ? controller.signal : undefined
        });
        const result = await response.json().catch(() => ({}));

        if (response.ok && result.success) {
          lastSentAt = Date.now();
          try { localStorage.setItem(STORE_KEY, String(lastSentAt)); } catch (error) { /* ignore */ }
          accept('Sent. I’ll reply soon.');
        } else if (response.status === 429) {
          setNote('That was a lot of messages at once. Wait a minute and try again, or message me on Instagram.', 'err');
        } else {
          setNote('That didn’t send. Try again in a moment, or message me on Instagram.', 'err');
        }
      } catch (error) {
        setNote(
          error && error.name === 'AbortError'
            ? 'The form is taking too long to answer. Check your connection and try again, or message me on Instagram.'
            : 'Couldn’t send — check your connection and try again, or message me on Instagram.',
          'err'
        );
      } finally {
        if (timer) clearTimeout(timer);
        sending = false;
        form.removeAttribute('aria-busy');
        if (button) {
          button.disabled = false;
          button.textContent = label;
        }
      }
    });
  }

  // The footer game script is only fetched once the footer comes close, so it
  // stays off the critical path for visitors who never scroll that far.
  const gameRoot = document.querySelector('[data-game]');
  if (gameRoot) {
    const loadGame = () => {
      const script = document.createElement('script');
      script.src = 'assets/js/flappy.js?v=9';
      script.async = true;
      document.head.appendChild(script);
    };
    if ('IntersectionObserver' in window) {
      const gameIO = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        gameIO.disconnect();
        loadGame();
      }, { rootMargin: '320px 0px' });
      gameIO.observe(gameRoot);
    } else {
      loadGame();
    }
  }
})();
