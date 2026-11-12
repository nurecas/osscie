// Entry point.

import { App } from './app/app.js';

const root = document.getElementById('app');
const framed = (() => { try { return window.top !== window.self; } catch { return true; } })();
const app = new App(root);
// exposed for debugging and the end-to-end tests; holds no secrets
window.osscie = app;
// Osscie asks for devices and keeps your sessions: it only runs as a page of its own, never inside
// another site's frame, where clicks could be steered (clickjacking)
const started = framed ? Promise.reject(new Error('Osscie opens in its own tab. Open it directly at its address.')) : app.start();
started.catch((err) => {
  const boot = document.getElementById('boot');
  if (boot) boot.remove();
  const box = document.createElement('div');
  box.className = 'hint-card';
  box.style.position = 'fixed';
  const title = document.createElement('div');
  title.textContent = 'Osscie could not start';
  title.style.fontWeight = '600';
  title.style.color = 'var(--text)';
  title.style.marginBottom = '8px';
  const msg = document.createElement('div');
  msg.textContent = String((err && err.message) || err);
  box.append(title, msg);
  document.body.append(box);
  console.error(err);
});
