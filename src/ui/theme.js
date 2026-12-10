'use strict';

(() => {
  const key = 'voicetrack.theme';
  const schemes = new Set(['system', 'paper', 'dark']);
  const media = matchMedia('(prefers-color-scheme: dark)');
  let choice = 'system';
  try {
    const saved = localStorage.getItem(key);
    if (schemes.has(saved)) choice = saved;
  } catch { /* Theme still works for this session. */ }

  function apply() {
    const effective = choice === 'system' ? media.matches ? 'dark' : 'paper' : choice;
    document.documentElement.dataset.theme = effective;
    window.VoiceTrackCore?.bus.emit('theme:changed', effective);
    const select = document.getElementById('theme-choice');
    if (select) select.value = choice;
  }

  function set(choiceValue) {
    if (!schemes.has(choiceValue)) return;
    choice = choiceValue;
    try { localStorage.setItem(key, choice); } catch { /* Theme still works for this session. */ }
    apply();
  }

  apply();
  media.addEventListener('change', () => { if (choice === 'system') apply(); });
  document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('theme-choice');
    if (select) {
      select.onchange = () => set(select.value);
      select.parentElement.prepend(window.VoiceTrackCore.icon('theme'));
    }
    apply();
  }, { once: true });
  window.VoiceTrackTheme = { set, current: () => choice };
})();
