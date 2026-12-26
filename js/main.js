/**
 * Micro Chaos — composition root.
 * Wires the registry, storage, sound, UI shell, privacy curtain and state
 * machine together, then hands control to GameManager in the HOME state.
 */
import { createDefaultRegistry } from './core/GameRegistry.js';
import { StorageManager } from './core/StorageManager.js';
import { SoundManager } from './core/SoundManager.js';
import { PassAndPlayCurtain } from './core/PassAndPlayCurtain.js';
import { GameManager } from './core/GameManager.js';
import { AppUI } from './ui/AppUI.js';

function boot() {
  const registry = createDefaultRegistry();
  const storage = new StorageManager();
  const sound = new SoundManager(storage.soundEnabled);
  const ui = new AppUI({ registry, storage, sound });
  const curtain = new PassAndPlayCurtain(document.getElementById('privacyCurtain'));
  const manager = new GameManager({ registry, storage, curtain, ui, sound });

  ui.connect(manager);

  // Small debug/QA handle; useful for the console smoke checks in README.md.
  window.__MICRO_CHAOS__ = { registry, storage, sound, ui, curtain, manager };

  // Release timers, listeners and audio if the page is actually unloaded.
  window.addEventListener('pagehide', () => manager.dispose(), { once: true });
}

boot();
