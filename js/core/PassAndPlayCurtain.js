/**
 * PassAndPlayCurtain — a reusable, opaque privacy screen.
 *
 * GameManager shows it before a human turn in any hidden-information game.
 * While open, the app root is inert and the game itself is paused, so timers,
 * animations and accidental taps cannot leak or change secret state.
 *
 * Usage:
 *   const action = await curtain.show({ playerName: 'Nadia', gameTitle: 'Mafia' });
 *   // action: 'ready' | 'quit' | 'dismissed'
 */
export class PassAndPlayCurtain {
  /** @param {HTMLElement} root existing overlay markup */
  constructor(root) {
    if (!(root instanceof HTMLElement)) throw new TypeError('[Curtain] Root element is required.');
    this.root = root;
    this.appRoot = document.getElementById('app');
    this._pending = null;
    this._previousFocus = null;
    this._isOpen = false;

    this.nameEl = root.querySelector('[data-curtain-player]');
    this.gameEl = root.querySelector('[data-curtain-game]');
    this.copyEl = root.querySelector('[data-curtain-copy]');
    this.readyBtn = root.querySelector('[data-curtain-ready]');
    this.quitBtn = root.querySelector('[data-curtain-quit]');

    if (!this.nameEl || !this.readyBtn || !this.quitBtn) {
      throw new Error('[Curtain] Missing required overlay elements.');
    }

    this._onReady = () => this._close('ready');
    this._onQuit = () => this._close('quit');
    this._onKeyDown = (event) => this._trapFocus(event);

    this.readyBtn.addEventListener('click', this._onReady);
    this.quitBtn.addEventListener('click', this._onQuit);
    this.root.addEventListener('keydown', this._onKeyDown);
  }

  /**
   * Show the curtain. Only one can be pending at a time.
   * @returns {Promise<'ready'|'quit'|'dismissed'>}
   */
  show({ playerName, gameTitle = '', copy = '' } = {}) {
    if (this._pending) this._close('dismissed');

    const displayName = String(playerName || 'Next Player').trim();
    this.nameEl.textContent = displayName.toLocaleLowerCase() === 'you' ? 'you' : (displayName || 'Next Player');
    if (this.gameEl) this.gameEl.textContent = String(gameTitle || '');
    if (this.copyEl) {
      this.copyEl.textContent = copy || 'The screen is locked. No peeking — the next move is yours alone.';
    }

    this._previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root.hidden = false;
    this.root.setAttribute('aria-hidden', 'false');
    this.root.classList.add('is-open');
    if (this.appRoot) this.appRoot.inert = true;
    document.body.classList.add('curtain-open');
    this._isOpen = true;

    // Focus after paint so mobile browsers reliably move the virtual cursor.
    requestAnimationFrame(() => this.readyBtn.focus({ preventScroll: true }));

    return new Promise((resolve) => {
      this._pending = resolve;
    });
  }

  hide() {
    this._close('dismissed');
  }

  destroy() {
    this._close('dismissed');
    this.readyBtn.removeEventListener('click', this._onReady);
    this.quitBtn.removeEventListener('click', this._onQuit);
    this.root.removeEventListener('keydown', this._onKeyDown);
  }

  _close(action) {
    const resolve = this._pending;
    this._pending = null;
    this._isOpen = false;

    this.root.classList.remove('is-open');
    this.root.hidden = true;
    this.root.setAttribute('aria-hidden', 'true');
    if (this.appRoot) this.appRoot.inert = false;
    document.body.classList.remove('curtain-open');

    if (this._previousFocus?.isConnected) {
      this._previousFocus.focus({ preventScroll: true });
    }
    this._previousFocus = null;

    if (resolve) resolve(action);
  }

  /** Keep keyboard focus inside the privacy dialog while it is open. */
  _trapFocus(event) {
    if (!this._isOpen) return;
    if (event.key !== 'Tab') return;
    const focusable = [this.readyBtn, this.quitBtn].filter((node) => !node.disabled);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
