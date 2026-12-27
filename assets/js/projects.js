(() => {
  const dialog = document.getElementById('all-projects');
  if (!dialog || typeof dialog.showModal !== 'function') return;

  const openBtn = document.querySelector('[data-projects-open]');
  const closeBtn = dialog.querySelector('[data-projects-close]');
  const HASH = '#all-projects';
  let opener = null;
  let downOnBackdrop = false;

  const remember = (url, replace) => {
    try {
      if (replace) history.replaceState(null, '', url);
      else history.pushState(null, '', url);
    } catch (error) { /* history can be unavailable (sandboxed frames, file://) */ }
  };

  const open = (trigger) => {
    if (dialog.open) return;
    opener = trigger || document.activeElement;
    dialog.showModal();
    document.documentElement.classList.add('has-drawer');
    if (location.hash !== HASH) {
      remember(HASH, false);
    }
  };

  const close = () => {
    if (dialog.open) dialog.close();
  };

  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('has-drawer');
    if (location.hash === HASH) {
      remember(location.pathname + location.search, true);
    }
    if (opener && typeof opener.focus === 'function') opener.focus();
    opener = null;
  });

  if (openBtn) {
    openBtn.addEventListener('click', () => open(openBtn));
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', close);
  }

  // A click on the backdrop (the dialog element itself) closes it, unless the
  // press started inside the panel (e.g. a text selection dragged outward).
  const markDown = (event) => { downOnBackdrop = event.target === dialog; };
  dialog.addEventListener('pointerdown', markDown);
  dialog.addEventListener('mousedown', markDown);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && downOnBackdrop) close();
    downOnBackdrop = false;
  });

  window.addEventListener('hashchange', () => {
    if (location.hash === HASH) open(openBtn);
    else if (dialog.open) close();
  });

  if (location.hash === HASH) {
    open(openBtn);
  }
})();
