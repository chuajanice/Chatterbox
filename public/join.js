const form = document.querySelector('#registration');
const openApp = document.querySelector('#open-app');
const help = document.querySelector('#handoff-help');
const phoneAddress = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
openApp.href = phoneAddress ? 'chatterbox://open?server=' + encodeURIComponent(location.origin) : 'chatterbox://open';
if (!phoneAddress) help.textContent = 'On your phone, open the laptop’s printed LAN or Tailscale address. Keep using that server for your account.';
openApp.addEventListener('click', () => {
  help.textContent = 'If Android did not open Chatterbox, install the APK on your phone, then tap Open Android app again.';
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  const error = document.querySelector('#error');
  button.disabled = true;
  button.textContent = 'Creating account…';
  error.hidden = true;
  try {
    const response = await fetch('/api/signup', {method:'POST', credentials:'omit',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.fromEntries(new FormData(form))),
      signal:AbortSignal.timeout(15000)});
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'Registration failed. Try again.');
    form.reset();
    document.querySelector('#signup').hidden = true;
    document.querySelector('#handoff-title').textContent = 'Continue on Android';
    const success = document.querySelector('#success');
    success.hidden = false;
    success.focus();
    if (/Android/i.test(navigator.userAgent)) location.href = openApp.href;
  } catch (failure) {
    error.textContent = failure.name === 'TimeoutError' || failure instanceof TypeError ?
      'The server could not confirm registration. Check your connection. If you already registered, sign in on Android.' : failure.message;
    error.hidden = false;
  } finally { button.disabled = false; button.textContent = 'Create account'; }
});
