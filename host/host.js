// Fenetre de l'hote : capture l'ecran, ouvre une liaison video directe vers chaque joueur,
// recoit leurs touches par cette liaison et les passe au processus principal.
'use strict';
const $ = (id) => document.getElementById(id);
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

let stream = null;
let track = null;
let state = { viewers: [], ctrl: null, locked: false };
const peers = new Map(); // id -> { pc, sender, dc, pendingIce, hasRemote }

let quality = parseInt(localStorage.getItem('quality') || '720', 10);
$('quality').value = String(quality);

async function startCapture() {
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60, max: 60 }, width: { max: 1920 }, height: { max: 1080 } },
      audio: false,
    });
    track = stream.getVideoTracks()[0];
    track.contentHint = 'motion'; // priorite a la fluidite, comme pour un jeu
    track.addEventListener('ended', () => $('alertCapture').classList.remove('hidden'));
    window.pm.send({ t: 'ready' });
  } catch (e) {
    $('alertCapture').classList.remove('hidden');
  }
}

function applyQuality(id) {
  const p = peers.get(id);
  if (!p || !track) return;
  let params;
  try { params = p.sender.getParameters(); } catch { return; }
  if (!params.encodings || !params.encodings.length) return;
  const isCtrl = id === state.ctrl;
  const srcH = track.getSettings().height || 1080;
  // Chaque spectateur coute une compression video de plus au PC : on la garde tres legere
  // pour laisser toute la puissance a l'image de celui qui pilote.
  // Celui qui pilote choisit lui-meme entre fluide et net ; sinon c'est le reglage de l'hote.
  const q = p.quality || quality;
  const targetH = isCtrl ? q : 360;
  const enc = params.encodings[0];
  enc.scaleResolutionDownBy = Math.max(1, srcH / targetH);
  enc.maxFramerate = isCtrl ? 60 : 15;
  enc.maxBitrate = isCtrl ? (q >= 1080 ? 10000000 : q >= 720 ? 6000000 : 3500000) : 600000;
  enc.priority = enc.networkPriority = isCtrl ? 'high' : 'low';
  params.degradationPreference = isCtrl ? 'maintain-framerate' : 'balanced';
  p.sender.setParameters(params).catch(() => {});
}

function preferH264(transceiver) {
  // H264 en premier : c'est le format que la carte graphique sait compresser elle-meme,
  // donc celui qui pese le moins sur le PC pendant que le jeu tourne.
  for (const side of [RTCRtpReceiver, RTCRtpSender]) {
    try {
      const caps = side.getCapabilities('video');
      const h264 = caps.codecs.filter((c) => c.mimeType === 'video/H264');
      const rest = caps.codecs.filter((c) => c.mimeType !== 'video/H264');
      if (!h264.length) return;
      transceiver.setCodecPreferences([...h264, ...rest]);
      return;
    } catch { /* liste refusee : on essaie l'autre, sinon le navigateur choisira */ }
  }
}

async function addPeer(id) {
  removePeer(id);
  const pc = new RTCPeerConnection({ iceServers: ICE });
  const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
  preferH264(tr);
  const dc = pc.createDataChannel('input', { ordered: true });
  // Canal a part pour les mouvements de souris : un paquet perdu n'est pas renvoye, le suivant
  // le remplace. Sinon un seul paquet perdu retarde tous les mouvements qui suivent.
  const dm = pc.createDataChannel('mouse', { ordered: false, maxRetransmits: 0 });
  const p = { pc, sender: tr.sender, dc, pendingIce: [], hasRemote: false };
  peers.set(id, p);

  dc.onmessage = dm.onmessage = (e) => { if (typeof e.data === 'string') window.pm.send({ t: 'input', id, d: e.data }); };
  pc.onicecandidate = (e) => { if (e.candidate) window.pm.send({ t: 'signal', id, data: { ice: e.candidate.toJSON() } }); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'connected') applyQuality(id); };

  try {
    await pc.setLocalDescription(await pc.createOffer());
    applyQuality(id);
    window.pm.send({ t: 'signal', id, data: { sdp: pc.localDescription.toJSON() } });
  } catch { removePeer(id); }
}

function removePeer(id) {
  const p = peers.get(id);
  if (!p) return;
  try { p.pc.close(); } catch { /* deja ferme */ }
  peers.delete(id);
}

async function onSignal(id, data) {
  const p = peers.get(id);
  if (!p || !data) return;
  try {
    if (data.sdp && data.sdp.type === 'answer') {
      await p.pc.setRemoteDescription(data.sdp);
      p.hasRemote = true;
      for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (data.ice) {
      if (p.hasRemote) await p.pc.addIceCandidate(data.ice).catch(() => {});
      else p.pendingIce.push(data.ice);
    }
  } catch { /* reponse invalide : ignoree */ }
}

function render(s) {
  const prevCtrl = state.ctrl;
  state = s;
  if (prevCtrl !== s.ctrl) { applyQuality(prevCtrl); applyQuality(s.ctrl); }

  const dot = $('tunDot'), txt = $('tunTxt');
  const map = {
    starting: ['warn', 'Création du lien…'],
    ok: ['ok', 'Lien prêt. Il change à chaque lancement de PasseMain.'],
    error: ['bad', 'Lien coupé (Internet ?). Nouvel essai dans quelques secondes…'],
    missing: ['bad', 'Fichier cloudflared.exe introuvable dans le dossier bin.'],
    off: ['warn', 'Lien public désactivé.'],
  };
  const [cls, label] = map[s.tunnel] || map.starting;
  dot.className = 'dot ' + cls;
  txt.textContent = label;
  $('link').textContent = s.link || '';
  $('copy').disabled = !s.link;

  const ctrlViewer = s.viewers.find((v) => v.id === s.ctrl);
  $('who').textContent = s.locked ? 'Contrôle bloqué' : (ctrlViewer ? ctrlViewer.name : 'Personne');
  $('revoke').disabled = !ctrlViewer;
  $('lock').textContent = s.locked ? 'Débloquer le contrôle' : 'Bloquer le contrôle';
  $('lock').classList.toggle('on', s.locked);

  $('count').textContent = String(s.viewers.length);
  const ul = $('list');
  ul.textContent = '';
  if (!s.viewers.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = "Personne pour l'instant.";
    ul.appendChild(li);
  }
  for (const v of s.viewers) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = v.name;
    li.appendChild(name);
    if (v.id === s.ctrl) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = 'a la main';
      li.appendChild(b);
    }
    ul.appendChild(li);
  }

  $('idle').value = String(s.idleSec);
  if (document.activeElement !== $('capture')) $('capture').value = s.capture || 'classic';
  $('alertBlocked').classList.toggle('hidden', !s.blocked);
  $('alertDry').classList.toggle('hidden', !s.dry);
  $('fwBox').classList.toggle('hidden', s.fw !== false);

  // Liste des jeux Steam installes : on ne la reconstruit que si elle a change.
  const sig = (s.games || []).map((g) => g.id).join(',');
  const sel = $('game');
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.textContent = '';
    const none = document.createElement('option');
    none.value = ''; none.textContent = (s.games || []).length ? 'Aucun (bouton masqué)' : 'Aucun jeu Steam trouvé';
    sel.appendChild(none);
    for (const g of s.games || []) {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = g.name;
      sel.appendChild(o);
    }
  }
  sel.value = s.gameId || '';
  $('gameTest').disabled = !s.gameId;

  if (document.activeElement !== $('wakeLink')) $('wakeLink').placeholder = s.wake ? 'Page reliée (colle un autre lien pour changer)' : 'https://redriot1000.github.io/passemain/reveil.html#…';
  $('wakeShowLink').checked = !!s.wakeShowLink;
  $('autostart').checked = !!s.autostart;
  $('netWakeState').textContent = s.netWake === true ? 'autorisé' : s.netWake === false ? 'pas autorisé' : 'pas de carte réseau par câble trouvée';
  $('netWakeState').style.color = s.netWake === true ? '#5fd38a' : '#f0a94a';
  $('netWakeBtn').disabled = s.netWake === null;
  wakeLockOn = s.wakeLock;
  $('wakeLockState').textContent = s.wakeLock === true ? 'demandé' : s.wakeLock === false ? 'pas demandé' : 'inconnu';
  $('wakeLockState').style.color = s.wakeLock === false ? '#5fd38a' : s.wakeLock === true ? '#f0a94a' : '';
  $('wakeLockBtn').textContent = s.wakeLock === false ? 'Le redemander au réveil' : 'Ne plus le demander au réveil';
  $('sleep').value = String(s.sleepMin || 0);
  if (document.activeElement !== $('webhook')) $('webhook').placeholder = s.webhook ? 'Webhook enregistré (colle un nouveau lien pour le changer, vide pour désactiver)' : 'https://discord.com/api/webhooks/…';
  $('macs').textContent = (s.macs && s.macs.length)
    ? s.macs.map((m) => `${m.mac}  (${m.name})`).join('\n')
    : 'Aucune carte réseau par câble active : branche le câble Ethernet.';
  $('macs').style.whiteSpace = 'pre-wrap';
  $('ver').textContent = `PasseMain ${s.version}` + (s.updated ? ' · mise à jour installée à ce lancement' : ' · mises à jour automatiques au lancement');
}

// Mesures de l'image envoyee a celui qui pilote : pour savoir ce qui limite quand ca saccade.
setInterval(async () => {
  const p = peers.get(state.ctrl);
  const el = $('stats');
  if (!p) { el.textContent = ''; return; }
  try {
    const stats = await p.pc.getStats();
    const s = {};
    stats.forEach((r) => {
      if (r.type === 'media-source' && r.kind === 'video') { s.capFps = Math.round(r.framesPerSecond || 0); s.capW = r.width; s.capH = r.height; }
      if (r.type === 'candidate-pair' && r.nominated && r.availableOutgoingBitrate) s.upKbps = Math.round(r.availableOutgoingBitrate / 1000);
      if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
      const why = { cpu: 'limitée par la puissance du PC', bandwidth: 'limitée par la connexion', none: 'pas de limite', other: 'limitée (autre)' }[r.qualityLimitationReason] || '';
      const enc = r.encoderImplementation || '?';
      const hw = /MediaFoundation|NVENC|QSV|AMF|D3D|External/i.test(enc) ? 'carte graphique' : 'processeur';
      el.textContent = `Image envoyée : ${r.frameWidth || '?'}x${r.frameHeight || '?'} à ${Math.round(r.framesPerSecond || 0)} images/s · compression par le ${hw} (${enc}) · ${why}`;
      s.fps = Math.round(r.framesPerSecond || 0); s.w = r.frameWidth; s.h = r.frameHeight; s.enc = enc;
      s.limit = r.qualityLimitationReason || '';
      s.encMs = r.framesEncoded ? Math.round((r.totalEncodeTime / r.framesEncoded) * 1000) : 0;
      s.targetKbps = Math.round((r.targetBitrate || 0) / 1000);
      s.nack = r.nackCount || 0; s.pli = r.pliCount || 0;
    });
    // Envoye a celui qui pilote, pour son panneau « Mesures ».
    s.cap = state.capture === 'modern' ? 'autre méthode' : 'méthode habituelle';
    if (s.fps !== undefined) el.textContent = `Écran capturé à ${s.capFps || 0} images/s · ` + el.textContent;
    if (s.fps !== undefined) window.pm.send({ t: 'hoststats', s });
  } catch { /* liaison fermee entre-temps */ }
}, 2000);

window.pm.on((m) => {
  switch (m.t) {
    case 'join': addPeer(m.id); break;
    case 'leave': removePeer(m.id); break;
    case 'signal': onSignal(m.id, m.data); break;
    case 'state': render(m); break;
    case 'quality': { const p = peers.get(m.id); if (p) { p.quality = m.q; applyQuality(m.id); } break; }
    case 'wake-result':
      $('wakeMsg').textContent = m.text;
      $('wakeMsg').style.color = m.ok ? 'var(--ok)' : 'var(--bad)';
      if (m.ok) $('wakeLink').value = '';
      break;
    case 'webhook-result':
      $('webhookMsg').textContent = m.text;
      $('webhookMsg').style.color = m.ok ? 'var(--ok)' : 'var(--bad)';
      if (m.ok) $('webhook').value = '';
      break;
  }
});

const saveWake = () => window.pm.send({ t: 'wake-link', url: $('wakeLink').value, showLink: $('wakeShowLink').checked });
$('wakeSave').onclick = saveWake;
$('wakeShowLink').onchange = saveWake;
$('game').onchange =() => window.pm.send({ t: 'game', id: $('game').value });
$('gameTest').onclick = () => window.pm.send({ t: 'game-test' });
$('autostart').onchange =() => window.pm.send({ t: 'autostart', on: $('autostart').checked });
$('sleep').onchange = () => window.pm.send({ t: 'sleep', min: $('sleep').value });
$('webhookSave').onclick = () => {
  $('webhookMsg').textContent = 'Envoi du message de test…';
  $('webhookMsg').style.color = 'var(--dim)';
  window.pm.send({ t: 'webhook', url: $('webhook').value });
};

$('copy').onclick = () => {
  window.pm.send({ t: 'copy' });
  $('copy').textContent = 'Copié !';
  setTimeout(() => { $('copy').textContent = 'Copier le lien'; }, 1500);
};
$('fw').onclick = () => window.pm.send({ t: 'firewall' });
let wakeLockOn = null;
$('wakeLockBtn').onclick = () => window.pm.send({ t: 'wakelock', on: wakeLockOn === false });
$('netWakeBtn').onclick = () => window.pm.send({ t: 'netwake' });
$('autologonBtn').onclick = () => window.pm.send({ t: 'autologon' });
$('newpass').onclick =() => window.pm.send({ t: 'newpass' });
$('revoke').onclick = () => window.pm.send({ t: 'revoke' });
$('lock').onclick = () => window.pm.send({ t: 'lock', on: !state.locked });
$('idle').onchange = () => window.pm.send({ t: 'idle', sec: $('idle').value });
$('capture').onchange = () => window.pm.send({ t: 'capture', mode: $('capture').value });
$('quality').onchange = () => {
  quality = parseInt($('quality').value, 10);
  localStorage.setItem('quality', String(quality));
  for (const id of peers.keys()) applyQuality(id);
};

startCapture();
