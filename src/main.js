// Entry point.

import { App } from './app/app.js';

const root = document.getElementById('app');
const app = new App(root);
// exposed for debugging and the end-to-end tests; holds no secrets
window.spanda = app;
app.start().catch((err) => {
  const boot = document.getElementById('boot');
  if (boot) boot.remove();
  const box = document.createElement('div');
  box.className = 'hint-card';
  box.style.position = 'fixed';
  const title = document.createElement('div');
  title.textContent = 'Spanda could not start';
  title.style.fontWeight = '600';
  title.style.color = 'var(--text)';
  title.style.marginBottom = '8px';
  const msg = document.createElement('div');
  msg.textContent = String((err && err.message) || err);
  box.append(title, msg);
  document.body.append(box);
  console.error(err);
});
