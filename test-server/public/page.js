const $ = (id) => document.getElementById(id);
const show = (el, v) => { $(el).textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2); };
const fail = (el) => (e) => show(el, `Network error: ${e.message}`);

$('fetchPost').onclick = () => {
  show('fetchOut', 'waiting…');
  fetch('/api/echo', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test': 'original' }, body: $('json').value })
    .then((r) => r.json()).then((j) => show('fetchOut', j)).catch(fail('fetchOut'));
};

$('xhrGet').onclick = () => {
  show('xhrOut', 'waiting…');
  const x = new XMLHttpRequest();
  x.open('GET', '/api/profile?via=xhr');
  x.onload = () => show('xhrOut', `${x.status}\n${x.responseText}`);
  x.onerror = () => show('xhrOut', 'Network error (dropped?)');
  x.send();
};

$('redirect').onclick = () => fetch('/api/redirect').then(async (r) => show('edgeOut', `${r.status} ${r.url}\n${await r.text()}`)).catch(fail('edgeOut'));
$('noContent').onclick = () => fetch('/api/nocontent', { method: 'DELETE' }).then((r) => show('edgeOut', `status ${r.status}`)).catch(fail('edgeOut'));
$('gzip').onclick = () => fetch('/api/gzip').then((r) => r.json()).then((j) => show('edgeOut', j)).catch(fail('edgeOut'));
$('binary').onclick = () => fetch('/api/binary').then((r) => r.arrayBuffer()).then((b) => show('edgeOut', `${b.byteLength} bytes, starts ${[...new Uint8Array(b).slice(0, 4)].join(',')}`)).catch(fail('edgeOut'));
$('image').onclick = () => { $('img').src = `/icon.png?t=${Date.now()}`; };
