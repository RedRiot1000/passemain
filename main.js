// PasseMain - appli hote (tourne sur le PC a partager).
// Role : sert la page des joueurs, verifie le mot de passe, decide qui a la main,
// relaie la mise en relation WebRTC et rejoue clavier / souris via inputhelper.exe.
const { app, BrowserWindow, ipcMain, session, desktopCapturer, clipboard, powerSaveBlocker, powerMonitor, screen, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { WebSocketServer } = require('ws');

const SELFTEST = process.argv.includes('--selftest');
const DRY = SELFTEST || process.argv.includes('--dry');
const BIN = path.join(__dirname, 'bin');
const MAX_VIEWERS = 12;

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// WebRtcHideLocalIpsWithMdns coupe : le PC annonce sa vraie adresse locale, sinon un joueur
// branche sur la meme box ne le trouve pas.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,WebRtcHideLocalIpsWithMdns');
// Retard de l'image : on demande aux navigateurs des joueurs d'afficher chaque image des qu'elle arrive,
// sans la garder en tampon pour lisser (c'est ce tampon qui ajoutait 60 ms et plus). PM_NOLOWLAT=1 pour comparer.
if (!process.env.PM_NOLOWLAT) app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/');
// Methode de capture de l'ecran : a choisir avant le demarrage, donc lue ici directement dans le fichier.
// « modern » = capture graphique de Windows, a essayer quand la methode habituelle plafonne a 30 images/s
// (cas courant des portables a deux cartes graphiques).
let captureMode = 'classic';
try {
  if (SELFTEST) captureMode = process.env.PM_CAPTURE === 'modern' ? 'modern' : 'classic';
  else if (JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8')).capture === 'modern') captureMode = 'modern';
} catch { /* premier lancement */ }
if (captureMode === 'modern') app.commandLine.appendSwitch('enable-features', 'AllowWgcScreenCapturer');

// ---------------------------------------------------------------- touches
// KeyboardEvent.code (position physique de la touche) -> [scancode, etendue].
// On passe par la position physique : AZERTY / QWERTY n'a donc aucune importance.
const KEYS = {
  Escape: [0x01, 0], Digit1: [0x02, 0], Digit2: [0x03, 0], Digit3: [0x04, 0], Digit4: [0x05, 0],
  Digit5: [0x06, 0], Digit6: [0x07, 0], Digit7: [0x08, 0], Digit8: [0x09, 0], Digit9: [0x0A, 0],
  Digit0: [0x0B, 0], Minus: [0x0C, 0], Equal: [0x0D, 0], Backspace: [0x0E, 0], Tab: [0x0F, 0],
  KeyQ: [0x10, 0], KeyW: [0x11, 0], KeyE: [0x12, 0], KeyR: [0x13, 0], KeyT: [0x14, 0],
  KeyY: [0x15, 0], KeyU: [0x16, 0], KeyI: [0x17, 0], KeyO: [0x18, 0], KeyP: [0x19, 0],
  BracketLeft: [0x1A, 0], BracketRight: [0x1B, 0], Enter: [0x1C, 0], ControlLeft: [0x1D, 0],
  KeyA: [0x1E, 0], KeyS: [0x1F, 0], KeyD: [0x20, 0], KeyF: [0x21, 0], KeyG: [0x22, 0],
  KeyH: [0x23, 0], KeyJ: [0x24, 0], KeyK: [0x25, 0], KeyL: [0x26, 0], Semicolon: [0x27, 0],
  Quote: [0x28, 0], Backquote: [0x29, 0], ShiftLeft: [0x2A, 0], Backslash: [0x2B, 0],
  KeyZ: [0x2C, 0], KeyX: [0x2D, 0], KeyC: [0x2E, 0], KeyV: [0x2F, 0], KeyB: [0x30, 0],
  KeyN: [0x31, 0], KeyM: [0x32, 0], Comma: [0x33, 0], Period: [0x34, 0], Slash: [0x35, 0],
  ShiftRight: [0x36, 0], NumpadMultiply: [0x37, 0], AltLeft: [0x38, 0], Space: [0x39, 0],
  CapsLock: [0x3A, 0], F1: [0x3B, 0], F2: [0x3C, 0], F3: [0x3D, 0], F4: [0x3E, 0], F5: [0x3F, 0],
  F6: [0x40, 0], F7: [0x41, 0], F8: [0x42, 0], F9: [0x43, 0], F10: [0x44, 0],
  Numpad7: [0x47, 0], Numpad8: [0x48, 0], Numpad9: [0x49, 0], NumpadSubtract: [0x4A, 0],
  Numpad4: [0x4B, 0], Numpad5: [0x4C, 0], Numpad6: [0x4D, 0], NumpadAdd: [0x4E, 0],
  Numpad1: [0x4F, 0], Numpad2: [0x50, 0], Numpad3: [0x51, 0], Numpad0: [0x52, 0],
  NumpadDecimal: [0x53, 0], IntlBackslash: [0x56, 0], F11: [0x57, 0], F12: [0x58, 0],
  NumpadEnter: [0x1C, 1], ControlRight: [0x1D, 1], NumpadDivide: [0x35, 1], AltRight: [0x38, 1],
  Home: [0x47, 1], ArrowUp: [0x48, 1], PageUp: [0x49, 1], ArrowLeft: [0x4B, 1],
  ArrowRight: [0x4D, 1], End: [0x4F, 1], ArrowDown: [0x50, 1], PageDown: [0x51, 1],
  Insert: [0x52, 1], Delete: [0x53, 1],
};
// Les touches Windows ne sont volontairement pas dans la table : elles feraient sortir du jeu.

// ---------------------------------------------------------------- etat
let config = { pass: '', idleSec: 30, discordWebhook: '', sleepMin: 0, gameId: '', gameName: '', gameDir: '', wakeCode: '', wakeShowLink: false };
let steamGames = [];      // jeux Steam installes sur ce PC : [{ id, name, dir }]
let lastLaunch = 0;
let emptySince = Date.now(); // depuis quand plus personne n'est connecte
let updatedTo = process.argv.includes('--updated');
let configFile = null;
let win = null;
let rendererReady = false;
let port = 0;
let tunnel = { status: 'starting', url: '' }; // starting | ok | error | missing | off
let tunnelProc = null;
let helper = null;
let helperBlocked = false;
let quitting = false;

const viewers = new Map(); // id -> { ws, name, alive }
let nextId = 1;
let ctrl = null;           // id de celui qui a la main
let lastInput = 0;
let locked = false;        // l'hote bloque toute prise de main
const pressedKeys = new Map(); // "scan:ext" -> [scan, ext]
const pressedButtons = new Set();
const dryLines = [];
const chatLog = [];        // 50 derniers messages du chat (garde en memoire seulement, perdu a la fermeture)

function newPass() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(10)) s += abc[b % abc.length];
  return s;
}

function loadConfig() {
  if (!SELFTEST) {
    configFile = path.join(app.getPath('userData'), 'config.json');
    try { Object.assign(config, JSON.parse(fs.readFileSync(configFile, 'utf8'))); } catch { /* premier lancement */ }
  }
  if (typeof config.pass !== 'string' || config.pass.length < 6) config.pass = newPass();
  config.idleSec = Math.min(300, Math.max(10, parseInt(config.idleSec, 10) || 30));
  config.sleepMin = [0, 15, 30, 60].includes(Number(config.sleepMin)) ? Number(config.sleepMin) : 0;
  if (!webhookOk(config.discordWebhook)) config.discordWebhook = '';
  if (!/^\d{1,10}$/.test(String(config.gameId))) { config.gameId = ''; config.gameName = ''; config.gameDir = ''; }
  if (SELFTEST) { config.gameId = '1'; config.gameName = 'Jeu de test'; }
  if (!/^[a-z0-9]{16,40}$/.test(String(config.wakeCode))) config.wakeCode = '';
  config.wakeShowLink = config.wakeShowLink === true;
  config.capture = captureMode;
  saveConfig();
}

// ---------------------------------------------------------------- Discord, veille, adresse de reveil
function webhookOk(u) { return typeof u === 'string' && /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(u); }

// Poste un message dans le salon Discord choisi par l'hote (webhook colle dans les reglages).
function discord(text) {
  if (DRY || !webhookOk(config.discordWebhook)) return Promise.resolve(false);
  return fetch(config.discordWebhook, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: text }), signal: AbortSignal.timeout(8000),
  }).then((r) => r.ok).catch(() => false);
}

function announceLink() {
  if (tunnel.url) discord(`PasseMain est prêt, le PC est allumé : ${tunnel.url}/#${config.pass}`);
}

// ---------------------------------------------------------------- redemarrage a distance
// Pour un jeu ou un Windows qui ne repond plus alors que personne n'est devant le PC. N'importe quel
// joueur connecte peut le demander ; tout le monde est prevenu et peut annuler pendant le compte a rebours.
// (Si le PC est fige au point que PasseMain ne repond plus non plus, rien ne peut le redemarrer d'ici.)
const REBOOT_SEC = SELFTEST ? 2 : 20;
let rebootTimer = null;
let autoLogon = null; // true = Windows ouvre la session tout seul au demarrage

function checkAutoLogon() {
  if (SELFTEST) return;
  execFile('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', '/v', 'AutoAdminLogon'], { windowsHide: true }, (err, out) => {
    const m = /AutoAdminLogon\s+REG_\w+\s+(\S+)/.exec(String(out || ''));
    autoLogon = !!m && m[1] === '1';
    pushState();
  });
}

function requestReboot(id) {
  const v = viewers.get(id);
  if (!v || rebootTimer) return;
  for (const [, o] of viewers) send(o.ws, { t: 'reboot', by: v.name, sec: REBOOT_SEC });
  discord(`${v.name} redémarre le PC dans ${REBOOT_SEC} secondes.`);
  rebootTimer = setTimeout(() => {
    rebootTimer = null;
    if (DRY) { dryLines.push('REBOOT'); return; }
    // On previent la page « Reveiller » que le PC s'arrete, sans attendre plus de 4 s si Internet ne repond pas.
    Promise.race([sendStatus(false), new Promise((r) => setTimeout(r, 4000))])
      .finally(() => execFile('shutdown', ['/r', '/f', '/t', '0'], { windowsHide: true }, () => {}));
  }, REBOOT_SEC * 1000);
}

function cancelReboot(id) {
  const v = viewers.get(id);
  if (!v || !rebootTimer) return;
  clearTimeout(rebootTimer); rebootTimer = null;
  for (const [, o] of viewers) send(o.ws, { t: 'reboot', cancel: true, by: v.name });
  discord(`Redémarrage annulé par ${v.name}.`);
}

function sleepNow() {
  emptySince = Date.now();
  if (DRY) return;
  Promise.all([discord('Plus personne de connecté : le PC se met en veille.'), sendStatus(false)]).finally(() => {
    execFile('powershell', ['-NoProfile', '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"],
    { windowsHide: true }, () => {});
  });
}

// ---------------------------------------------------------------- etat affiche sur la page « Reveiller »
// PasseMain depose son etat (allume, jeu lance, qui a la main) sur le meme service que l'ordre
// de reveil, dans un sujet derive du code de la page. Le service limite le nombre de messages
// par jour : on n'envoie qu'aux changements, espaces d'au moins 90 s, plus un rappel toutes les 10 min.
const STATUS_SERVER = 'https://ntfy.sh';
let gameOn = false;
let statusKey = '';
let statusAt = 0;
let statusTimer = null;

function buildStatus(on) {
  const s = { v: 1, on: !!on, t: Math.floor(Date.now() / 1000) };
  if (!on) return s;
  const c = viewers.get(ctrl);
  s.game = config.gameId ? gameOn : null;
  s.gameName = config.gameName || '';
  s.n = viewers.size;
  s.ctrl = c ? c.name : '';
  if (config.wakeShowLink && tunnel.url) s.link = `${tunnel.url}/#${config.pass}`;
  return s;
}

function sendStatus(on) {
  clearTimeout(statusTimer);
  statusTimer = null;
  if (!config.wakeCode) return Promise.resolve();
  const s = buildStatus(on);
  statusKey = JSON.stringify(Object.assign({}, s, { t: 0 }));
  statusAt = Date.now();
  if (DRY) return Promise.resolve();
  return fetch(`${STATUS_SERVER}/pm-${config.wakeCode}-pc`, {
    method: 'POST', body: JSON.stringify(s), headers: { 'User-Agent': 'PasseMain' }, signal: AbortSignal.timeout(6000),
  }).catch(() => {});
}

// urgent = tout de suite (allumage, extinction, jeu lance) ; sinon regroupe les changements.
function publishStatus(urgent) {
  if (!config.wakeCode) return;
  if (urgent) return void sendStatus(true);
  if (statusTimer) return;
  statusTimer = setTimeout(() => {
    statusTimer = null;
    if (JSON.stringify(Object.assign({}, buildStatus(true), { t: 0 })) !== statusKey) sendStatus(true);
  }, Math.max(1500, 90000 - (Date.now() - statusAt)));
}

// Adresses des cartes reseau par cable : c'est ce que le telephone relais doit connaitre pour reveiller le PC.
function wakeAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/wi-?fi|wlan|sans fil|wireless|bluetooth|virtual|vethernet|vmware|vbox|loopback|tailscale|zerotier|hamachi|vpn/i.test(name)) continue;
    const a = (list || []).find((x) => !x.internal && x.mac && x.mac !== '00:00:00:00:00:00');
    if (a) out.push({ name, mac: a.mac.toUpperCase() });
  }
  return out;
}

function saveConfig() {
  if (!configFile) return;
  try { fs.writeFileSync(configFile, JSON.stringify(config, null, 2)); } catch { /* tant pis */ }
}

// ---------------------------------------------------------------- clavier / souris
function startHelper() {
  const exe = path.join(BIN, 'inputhelper.exe');
  if (!fs.existsSync(exe)) { helperBlocked = true; return; }
  helper = spawn(exe, DRY ? ['--dry'] : [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  helper.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line === 'ERR blocked') { helperBlocked = true; pushState(); }
      else if (line.startsWith('DRY ')) { dryLines.push(line.slice(4)); if (dryLines.length > 500) dryLines.shift(); }
    }
  });
  helper.stdin.on('error', () => {});
  helper.on('exit', () => { helper = null; if (!quitting) setTimeout(startHelper, 1000); });
}

function helperSend(line) {
  if (helper && helper.stdin.writable) helper.stdin.write(line + '\n');
}

function releaseAll() {
  for (const [scan, ext] of pressedKeys.values()) helperSend(`k ${scan} ${ext} 0`);
  for (const n of pressedButtons) helperSend(`b ${n} 0`);
  pressedKeys.clear();
  pressedButtons.clear();
}

function isDown(code) {
  const k = KEYS[code];
  return pressedKeys.has(k[0] + ':' + k[1]);
}

function clampInt(v, max) {
  v = Math.round(Number(v));
  if (!Number.isFinite(v)) return 0;
  return Math.max(-max, Math.min(max, v));
}

function handleInput(id, raw) {
  if (id !== ctrl || typeof raw !== 'string' || raw.length > 200) return;
  let a;
  try { a = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(a)) return;
  if (a[0] === 'r') return releaseAll(); // le joueur a perdu la capture de sa souris : on relache tout
  lastInput = Date.now();
  switch (a[0]) {
    case 'm': {
      const dx = clampInt(a[1], 3000), dy = clampInt(a[2], 3000);
      if (dx || dy) helperSend(`m ${dx} ${dy}`);
      break;
    }
    case 'b': {
      const n = clampInt(a[1], 4);
      if (n < 0) return;
      const d = a[2] ? 1 : 0;
      if (d) pressedButtons.add(n); else if (!pressedButtons.delete(n)) return;
      helperSend(`b ${n} ${d}`);
      break;
    }
    case 'w': {
      const n = clampInt(a[1], 10);
      if (n) helperSend(`w ${n * 120}`);
      break;
    }
    case 'k': {
      const k = typeof a[1] === 'string' && Object.prototype.hasOwnProperty.call(KEYS, a[1]) ? KEYS[a[1]] : null;
      if (!k) return;
      const id2 = k[0] + ':' + k[1];
      if (a[2]) {
        // Combinaisons qui feraient quitter ou perdre le jeu : jamais transmises.
        const alt = isDown('AltLeft') || isDown('AltRight');
        const ctl = isDown('ControlLeft') || isDown('ControlRight');
        if (alt && (a[1] === 'F4' || a[1] === 'Tab' || a[1] === 'Escape')) return;
        if (ctl && a[1] === 'Escape') return;
        if (ctl && alt && a[1] === 'Delete') return;
        if (pressedKeys.has(id2)) return;
        pressedKeys.set(id2, k);
        helperSend(`k ${k[0]} ${k[1]} 1`);
      } else {
        if (!pressedKeys.delete(id2)) return;
        helperSend(`k ${k[0]} ${k[1]} 0`);
      }
      break;
    }
  }
}

// ---------------------------------------------------------------- qui a la main
function nameOf(id) { const v = viewers.get(id); return v ? v.name : '?'; }

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function toast(id, text) { const v = viewers.get(id); if (v) send(v.ws, { t: 'toast', text }); }
function toastAll(text, except) { for (const [id, v] of viewers) if (id !== except) send(v.ws, { t: 'toast', text }); }

function setCtrl(id) {
  if (ctrl === id) return;
  releaseAll();
  ctrl = id;
  lastInput = Date.now();
  pushState();
}

function takeControl(id) {
  if (ctrl === id) return;
  if (locked) return toast(id, "L'hôte a bloqué le contrôle pour l'instant.");
  if (ctrl !== null) {
    toast(id, `${nameOf(ctrl)} a déjà la main. Il vient d'être prévenu.`);
    toast(ctrl, `${nameOf(id)} voudrait la main.`);
    return;
  }
  setCtrl(id);
  toastAll(`${nameOf(id)} a pris la main.`, id);
}

function releaseControl(id, why) {
  if (ctrl !== id) return;
  const name = nameOf(id);
  setCtrl(null);
  toastAll(why ? `${name} n'a plus la main (${why}).` : `${name} a rendu la main.`, why ? undefined : id);
}

function pushState() {
  const list = [...viewers].map(([id, v]) => ({ id, name: v.name }));
  for (const [, v] of viewers) send(v.ws, { t: 'state', viewers: list, ctrl, locked, idleSec: config.idleSec, game: config.gameId ? config.gameName : '', rb: { login: autoLogon, start: app.getLoginItemSettings().openAtLogin, hook: !!config.discordWebhook } });
  if (win && !win.isDestroyed()) {
    win.webContents.send('pm', {
      t: 'state', viewers: list, ctrl, locked, idleSec: config.idleSec, pass: config.pass,
      tunnel: tunnel.status, link: tunnel.url ? `${tunnel.url}/#${config.pass}` : '',
      blocked: helperBlocked, dry: DRY, version: app.getVersion(), fw: fwOk,
      updated: updatedTo, autostart: app.getLoginItemSettings().openAtLogin, sleepMin: config.sleepMin,
      webhook: !!config.discordWebhook, macs: wakeAddresses(),
      games: steamGames.map((g) => ({ id: g.id, name: g.name })), gameId: config.gameId,
      wake: !!config.wakeCode, wakeShowLink: config.wakeShowLink, capture: captureMode, wakeLock, netWake,
    });
  }
  publishStatus(false);
}

function toRenderer(msg) { if (rendererReady && win && !win.isDestroyed()) win.webContents.send('pm', msg); }

// ---------------------------------------------------------------- serveur des joueurs
function passOk(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(config.pass);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0];
      if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
        fs.readFile(path.join(__dirname, 'web', 'index.html'), (err, data) => {
          if (err) { res.writeHead(500); return res.end('erreur'); }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          });
          res.end(data);
        });
      } else { res.writeHead(404); res.end(); }
    });

    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
    wss.on('connection', (ws) => {
      let id = null;
      let fails = 0;
      ws.on('message', (data) => {
        let m;
        try { m = JSON.parse(data.toString()); } catch { return; }
        if (!m || typeof m !== 'object') return;

        if (id === null) {
          if (m.t !== 'hello') return;
          if (!passOk(m.pass)) {
            fails++;
            setTimeout(() => {
              send(ws, { t: 'denied', reason: 'Mot de passe incorrect. Redemande le lien à l\'hôte.' });
              if (fails >= 5) ws.close();
            }, 700);
            return;
          }
          if (viewers.size >= MAX_VIEWERS) { send(ws, { t: 'denied', reason: 'Trop de monde connecté.' }); return ws.close(); }
          const name = String(m.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 20) || 'Anonyme';
          id = String(nextId++);
          viewers.set(id, { ws, name, alive: true });
          send(ws, { t: 'welcome', id });
          if (chatLog.length) send(ws, { t: 'chatlog', list: chatLog }); // les derniers messages, pour celui qui arrive
          toRenderer({ t: 'join', id });
          toastAll(`${name} vient d'arriver.`, id);
          pushState();
          return;
        }

        switch (m.t) {
          case 'signal': toRenderer({ t: 'signal', id, data: m.data }); break;
          case 'take': takeControl(id); break;
          case 'release': releaseControl(id); break;
          case 'launch': launchGame(id); break;
          case 'reboot': if (m.cancel) cancelReboot(id); else requestReboot(id); break;
          case 'chat': { // message ecrit par un joueur, montre a tous (y compris a celui qui pilote)
            const v = viewers.get(id);
            const text = String(m.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
            if (!v || !text || Date.now() - (v.lastChat || 0) < 500) break;
            v.lastChat = Date.now();
            const msg = { t: 'chat', id, name: v.name, text, ts: Date.now() };
            chatLog.push(msg);
            if (chatLog.length > 50) chatLog.shift();
            for (const [, o] of viewers) send(o.ws, msg);
            break;
          }
          case 'ping': { // un spectateur montre un endroit de l'image a tout le monde
            const v = viewers.get(id);
            const x = Number(m.x), y = Number(m.y);
            if (!v || id === ctrl || Date.now() - (v.lastPing || 0) < 400) break;
            if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) break;
            v.lastPing = Date.now();
            for (const [, o] of viewers) send(o.ws, { t: 'ping', id, name: v.name, x, y });
            break;
          }
          case 'quality': {
            const q = [0, 540, 720, 1080].includes(Number(m.q)) ? Number(m.q) : 0;
            toRenderer({ t: 'quality', id, q });
            break;
          }
          case 'in': handleInput(id, typeof m.d === 'string' ? m.d : ''); break; // secours si le canal direct est ferme
        }
      });
      ws.on('pong', () => { const v = viewers.get(id); if (v) v.alive = true; });
      ws.on('close', () => {
        if (id === null) return;
        const name = nameOf(id);
        if (ctrl === id) setCtrl(null);
        viewers.delete(id);
        toRenderer({ t: 'leave', id });
        toastAll(`${name} est parti.`);
        pushState();
      });
      ws.on('error', () => {});
    });

    // Garde les connexions en vie a travers le tunnel et coupe celles qui sont mortes.
    setInterval(() => {
      for (const [, v] of viewers) {
        if (!v.alive) { v.ws.terminate(); continue; }
        v.alive = false;
        try { v.ws.ping(); } catch { /* deja ferme */ }
      }
    }, 20000);

    // Main rendue toute seule apres un moment sans rien toucher.
    setInterval(() => {
      if (ctrl !== null && Date.now() - lastInput > config.idleSec * 1000) releaseControl(ctrl, 'inactif');
    }, 1000);

    server.listen(SELFTEST ? 0 : 47800, '127.0.0.1', () => { port = server.address().port; resolve(); });
    server.on('error', () => {
      // Port deja pris : on en demande un libre.
      server.listen(0, '127.0.0.1');
    });
  });
}

// ---------------------------------------------------------------- tunnel (lien public)
function startTunnel() {
  if (SELFTEST || process.argv.includes('--no-tunnel')) { tunnel = { status: 'off', url: '' }; return pushState(); }
  const exe = path.join(BIN, 'cloudflared.exe');
  if (!fs.existsSync(exe)) { tunnel = { status: 'missing', url: '' }; return pushState(); }
  tunnel = { status: 'starting', url: '' };
  pushState();
  tunnelProc = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
  const onData = (d) => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(d.toString());
    if (m && tunnel.url !== m[0]) { tunnel = { status: 'ok', url: m[0] }; pushState(); setTimeout(announceLink, 4000); }
  };
  tunnelProc.stdout.on('data', onData);
  tunnelProc.stderr.on('data', onData);
  tunnelProc.on('error', () => {});
  tunnelProc.on('exit', () => {
    tunnelProc = null;
    if (quitting) return;
    tunnel = { status: 'error', url: '' };
    pushState();
    setTimeout(startTunnel, 5000);
  });
}

// ---------------------------------------------------------------- bouton « Lancer le jeu »
// On lit la liste des jeux Steam installes ; l'hote choisit lequel le bouton lance.
// Les joueurs ne peuvent lancer que ce jeu-la, rien d'autre.
function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, out) => resolve(err ? '' : String(out))));
}

async function scanGames() {
  if (SELFTEST) return;
  const found = [];
  try {
    const reg = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
    const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(reg);
    if (m) {
      const steam = m[1].trim();
      const libs = new Set([path.normalize(steam)]);
      try {
        const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const x of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(path.normalize(x[1].replace(/\\\\/g, '\\')));
      } catch { /* une seule bibliotheque */ }
      for (const lib of libs) {
        let files = [];
        try { files = fs.readdirSync(path.join(lib, 'steamapps')); } catch { continue; }
        for (const f of files) {
          const id = /^appmanifest_(\d+)\.acf$/.exec(f);
          if (!id) continue;
          try {
            const acf = fs.readFileSync(path.join(lib, 'steamapps', f), 'utf8');
            const name = /"name"\s+"([^"]+)"/.exec(acf);
            const dir = /"installdir"\s+"([^"]+)"/.exec(acf);
            if (!name || /redistributable|proton|steam linux runtime|steamworks/i.test(name[1])) continue;
            found.push({ id: id[1], name: name[1], dir: dir ? path.join(lib, 'steamapps', 'common', dir[1]) : '' });
          } catch { /* fichier illisible */ }
        }
      }
    }
  } catch { /* Steam absent */ }
  found.sort((a, b) => a.name.localeCompare(b.name));
  steamGames = found;
  if (!config.gameId) {
    const rob = found.find((g) => /rob\s*run/i.test(g.name));
    if (rob) { config.gameId = rob.id; config.gameName = rob.name; config.gameDir = rob.dir; saveConfig(); }
  }
  pushState();
}

async function gameRunning() {
  if (!config.gameDir) return false;
  const dir = config.gameDir.replace(/'/g, "''");
  const out = await run('powershell', ['-NoProfile', '-Command',
    `(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith('${dir}\\', [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1).Id`]);
  return /\d/.test(out);
}

// id = joueur qui a clique, ou null si c'est l'hote (bouton « Tester »).
async function launchGame(id) {
  const tell = (text) => { if (id !== null) toast(id, text); };
  if (!config.gameId) return tell("L'hôte n'a pas encore choisi le jeu à lancer.");
  if (Date.now() - lastLaunch < 45000) return tell("Le jeu vient d'être lancé, laisse-lui le temps de démarrer.");
  if (!DRY && await gameRunning()) return tell(`${config.gameName} tourne déjà.`);
  lastLaunch = Date.now();
  toastAll(`${id === null ? "L'hôte" : nameOf(id)} lance ${config.gameName}…`);
  if (DRY) { dryLines.push('LAUNCH ' + config.gameId); return; }
  shell.openExternal(`steam://rungameid/${config.gameId}`);
}

// ---------------------------------------------------------------- reseau local (meme box)
// Un joueur sur la meme box parle au PC en direct, sans passer par Internet. Le pare-feu de
// Windows bloque ces arrivees tant que PasseMain n'a pas sa regle. La creer demande l'accord
// de l'utilisateur (fenetre Windows « Oui / Non ») : on ne le fait que sur clic du bouton.
const FW_RULE = 'PasseMain-' + crypto.createHash('sha1').update(process.execPath.toLowerCase()).digest('hex').slice(0, 8);
let fwOk = true; // tant qu'on ne sait pas, on ne propose rien

function checkFirewall() {
  if (SELFTEST) return;
  execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + FW_RULE], { windowsHide: true }, (err) => {
    fwOk = !err;
    pushState();
  });
}

function openFirewall() {
  const cmdFile = path.join(app.getPath('userData'), 'reseau-local.cmd');
  const lines = [
    '@echo off', 'chcp 65001 >nul',
    `netsh advfirewall firewall add rule name="${FW_RULE}" dir=in action=allow program="${process.execPath}" enable=yes profile=any`,
  ];
  try { fs.writeFileSync(cmdFile, lines.join('\r\n') + '\r\n', 'utf8'); } catch { return; }
  const ps = `Start-Process -FilePath '${cmdFile.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait`;
  execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, () => checkFirewall());
}

// ---------------------------------------------------------------- reveil sans mot de passe
// Au reveil a distance, Windows s'arrete sur l'ecran de verrouillage : personne n'est la pour taper
// le mot de passe et PasseMain ne peut pas le faire. Ce reglage dit a Windows de ne plus le demander
// en sortie de veille. Le mot de passe du compte n'est ni lu ni change.
let wakeLock = null; // true = Windows demande le mot de passe au reveil, null = inconnu

function parseWakeLock(out) {
  const v = String(out).match(/0x[0-9a-f]{8}/gi);
  if (!v || v.length < 2) return null;
  return v.slice(-2).some((x) => parseInt(x, 16) !== 0); // secteur et batterie
}

function checkWakeLock() {
  if (SELFTEST) return;
  execFile('powercfg', ['/qh', 'SCHEME_CURRENT', 'SUB_NONE', 'CONSOLELOCK'], { windowsHide: true }, (err, out) => {
    wakeLock = err ? null : parseWakeLock(out);
    pushState();
  });
}

function setWakeLock(on) {
  if (SELFTEST) { dryLines.push(`WAKELOCK ${on ? 1 : 0}`); return; }
  const n = on ? 1 : 0;
  const cmdFile = path.join(app.getPath('userData'), 'reveil-mot-de-passe.cmd');
  const lines = [
    '@echo off', 'chcp 65001 >nul',
    `powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_NONE CONSOLELOCK ${n}`,
    `powercfg /SETDCVALUEINDEX SCHEME_CURRENT SUB_NONE CONSOLELOCK ${n}`,
    'powercfg /SETACTIVE SCHEME_CURRENT',
  ];
  try { fs.writeFileSync(cmdFile, lines.join('\r\n') + '\r\n', 'utf8'); } catch { return; }
  // Meme reglage pour les portables en « veille moderne », range dans le compte de l'utilisateur (sans droits admin).
  execFile('reg', ['add', 'HKCU\\Control Panel\\Desktop', '/v', 'DelayLockInterval', '/t', 'REG_DWORD', '/d', on ? '0' : '0xffffffff', '/f'], { windowsHide: true }, () => {});
  const ps = `Start-Process -FilePath '${cmdFile.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait`;
  execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, () => checkWakeLock());
}

// ---------------------------------------------------------------- reveil par le reseau depuis la veille
// Depuis l'arret, c'est la carte mere qui ecoute le signal de reveil. Depuis la veille, c'est Windows
// qui doit avoir autorise la carte reseau a reveiller le PC : sans ca, le signal est ignore.
const NET_LIST = "Get-NetAdapter -Physical | Where-Object { $_.MediaType -eq '802.3' }";
let netWake = null; // true = la carte reseau par cable peut reveiller le PC, null = inconnu ou pas de carte

function checkNetWake() {
  if (SELFTEST) return;
  const ps = `$a = ${NET_LIST}; $w = powercfg /devicequery wake_armed; if (-not $a) { 'NONE' } else { foreach ($x in $a) { if ($w -contains $x.InterfaceDescription) { 'ARMED' } else { 'NOT' } } }`;
  execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, (err, out) => {
    const t = String(out || '');
    netWake = err || /NONE/.test(t) ? null : !/NOT/.test(t) && /ARMED/.test(t);
    pushState();
  });
}

function armNetWake() {
  if (SELFTEST) { dryLines.push('NETWAKE'); return; }
  const file = path.join(app.getPath('userData'), 'reveil-veille.ps1');
  const lines = [
    `$a = ${NET_LIST}`,
    'foreach ($x in $a) {',
    '  try { Set-NetAdapterPowerManagement -Name $x.Name -WakeOnMagicPacket Enabled -ErrorAction Stop } catch {}',
    '  powercfg /deviceenablewake "$($x.InterfaceDescription)"',
    '}',
    '# Portables en « veille moderne » : garder le reseau pendant la veille, sur secteur.',
    'powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_NONE CONNECTIVITYINSTANDBY 1',
    'powercfg /SETACTIVE SCHEME_CURRENT',
  ];
  try { fs.writeFileSync(file, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8'); } catch { return; }
  const ps = `Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${file.replace(/'/g, "''")}"'`;
  execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, () => setTimeout(checkNetWake, 3000));
}

// ---------------------------------------------------------------- priorite
// Le jeu prend tout le processeur : sans coup de pouce, la capture et l'envoi de l'image
// passent apres lui et l'image perd des images par seconde.
function boostPriority() {
  if (SELFTEST) return;
  for (const m of app.getAppMetrics()) {
    try { os.setPriority(m.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* processus deja parti */ }
  }
  if (helper) { try { os.setPriority(helper.pid, os.constants.priority.PRIORITY_HIGH); } catch { /* idem */ } }
}

// ---------------------------------------------------------------- fenetre de l'hote
function createWindow() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      const primary = String(screen.getPrimaryDisplay().id);
      callback({ video: sources.find((s) => s.display_id === primary) || sources[0] });
    }).catch(() => callback({}));
  });

  win = new BrowserWindow({
    width: 520, height: 760, show: !SELFTEST, autoHideMenuBar: true, title: 'PasseMain',
    backgroundColor: '#14161b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'host', 'index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.on('pm', (event, m) => {
  if (!win || event.sender !== win.webContents || !m) return;
  switch (m.t) {
    case 'ready':
      rendererReady = true;
      for (const id of viewers.keys()) toRenderer({ t: 'join', id });
      pushState();
      break;
    case 'signal': { const v = viewers.get(m.id); if (v) send(v.ws, { t: 'signal', data: m.data }); break; }
    case 'input': handleInput(m.id, m.d); break;
    case 'revoke': if (ctrl !== null) releaseControl(ctrl, "repris par l'hôte"); break;
    case 'lock':
      locked = !!m.on;
      if (locked && ctrl !== null) releaseControl(ctrl, "repris par l'hôte"); else pushState();
      break;
    case 'idle':
      config.idleSec = Math.min(300, Math.max(10, parseInt(m.sec, 10) || 30));
      saveConfig(); pushState();
      break;
    case 'firewall': openFirewall(); break;
    case 'netwake': armNetWake(); break;
    case 'wakelock': setWakeLock(!!m.on); break;
    case 'autologon': if (!SELFTEST) execFile('cmd', ['/c', 'start', '', 'netplwiz'], { windowsHide: true }, () => {}); break;
    case 'capture': { // ne prend effet qu'au demarrage : on enregistre et on relance
      const mode = m.mode === 'modern' ? 'modern' : 'classic';
      if (mode === captureMode || SELFTEST) break;
      config.capture = mode; saveConfig();
      app.relaunch(); app.exit(0);
      break;
    }
    case 'game': {
      const g = steamGames.find((x) => x.id === String(m.id));
      config.gameId = g ? g.id : ''; config.gameName = g ? g.name : ''; config.gameDir = g ? g.dir : '';
      saveConfig(); pushState();
      break;
    }
    case 'wake-link': { // lien de la page « Reveiller » colle par l'hote : on n'en garde que le code
      const raw = String(m.url || '').trim();
      const code = /#([a-z0-9]{16,40})$/.exec(raw) || /^([a-z0-9]{16,40})$/.exec(raw);
      if (raw && !code) { win.webContents.send('pm', { t: 'wake-result', ok: false, text: "Lien non reconnu : colle le lien « Réveiller le PC » en entier, avec le code après le #." }); break; }
      if (raw) config.wakeCode = code[1];
      else if (m.clear) config.wakeCode = '';
      config.wakeShowLink = !!m.showLink;
      saveConfig(); pushState();
      if (config.wakeCode) sendStatus(true);
      win.webContents.send('pm', { t: 'wake-result', ok: true, text: config.wakeCode ? "Enregistré : la page « Réveiller » affiche maintenant l'état de ce PC." : 'Page « Réveiller » non reliée.' });
      break;
    }
    case 'game-test': launchGame(null); break;
    case 'games-refresh': scanGames(); break;
    case 'hoststats': { const v = viewers.get(ctrl); if (v) send(v.ws, { t: 'hs', s: m.s }); break; }
    case 'autostart':
      app.setLoginItemSettings({ openAtLogin: !!m.on, path: process.execPath });
      pushState();
      break;
    case 'sleep':
      config.sleepMin = [0, 15, 30, 60].includes(Number(m.min)) ? Number(m.min) : 0;
      emptySince = Date.now();
      saveConfig(); pushState();
      break;
    case 'webhook': {
      const u = String(m.url || '').trim();
      if (u && !webhookOk(u)) { win.webContents.send('pm', { t: 'webhook-result', ok: false, text: "Ce n'est pas un lien de webhook Discord." }); break; }
      config.discordWebhook = u;
      saveConfig(); pushState();
      if (!u) { win.webContents.send('pm', { t: 'webhook-result', ok: true, text: 'Envoi automatique désactivé.' }); break; }
      discord(tunnel.url ? `Test PasseMain réussi. Lien actuel : ${tunnel.url}/#${config.pass}` : 'Test PasseMain réussi.').then((ok) => {
        if (win && !win.isDestroyed()) win.webContents.send('pm', { t: 'webhook-result', ok, text: ok ? 'Message de test envoyé sur Discord.' : (DRY ? 'Mode test : rien envoyé.' : "Discord a refusé le message : vérifie le lien.") });
      });
      break;
    }
    case 'copy': if (tunnel.url) clipboard.writeText(`${tunnel.url}/#${config.pass}`); break;
    case 'newpass':
      config.pass = newPass(); saveConfig();
      for (const [, v] of viewers) v.ws.close(); // tout le monde doit repasser par le nouveau lien
      pushState();
      break;
  }
});

// ---------------------------------------------------------------- demarrage
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    // Mise a jour avant tout le reste : rien n'est encore lance, donc aucun fichier n'est occupe.
    const updateOnly = process.argv.includes('--update-only');
    // Jamais sur le dossier de developpement : la mise a jour ecraserait le code source.
    if (app.isPackaged && ((!SELFTEST && !process.argv.includes('--updated')) || updateOnly)) {
      try {
        const v = await require('./updater').updateIfNeeded(app.getVersion(), __dirname, app.getPath('temp'));
        if (updateOnly) { console.log(v ? `MAJ installee : ${v}` : 'MAJ : deja a jour'); return app.exit(0); }
        if (v) { app.relaunch({ args: process.argv.slice(1).concat('--updated') }); return app.exit(0); }
      } catch (e) {
        if (updateOnly) { console.log('MAJ : echec - ' + (e && e.message)); return app.exit(1); }
        /* pas d'Internet ou GitHub injoignable : on demarre avec la version actuelle */
      }
    }
    loadConfig();
    startHelper();
    await startServer();
    createWindow();
    powerSaveBlocker.start('prevent-display-sleep');
    startTunnel();
    checkFirewall();
    checkWakeLock();
    checkAutoLogon();
    checkNetWake();
    scanGames();
    setTimeout(boostPriority, 4000);
    setInterval(boostPriority, 30000);

    // Veille automatique : personne de connecte ET personne devant le PC depuis le delai choisi.
    setInterval(() => {
      if (viewers.size > 0) emptySince = Date.now();
      if (!config.sleepMin) return;
      const limit = config.sleepMin * 60000;
      if (Date.now() - emptySince > limit && powerMonitor.getSystemIdleTime() * 1000 > limit) sleepNow();
    }, 20000);
    // Au reveil : le compteur repart de zero et le lien est reposte sur Discord.
    powerMonitor.on('resume', () => { emptySince = Date.now(); setTimeout(announceLink, 20000); setTimeout(() => publishStatus(true), 12000); pushState(); });
    powerMonitor.on('suspend', () => { sendStatus(false); });
    powerMonitor.on('shutdown', () => { sendStatus(false); });

    // Etat pour la page « Reveiller » : le jeu tourne-t-il ? + rappel regulier pour montrer que le PC est toujours la.
    setInterval(async () => {
      if (!config.wakeCode) return;
      const now = config.gameDir && !DRY ? await gameRunning() : false;
      const changed = now !== gameOn;
      gameOn = now;
      if (changed || Date.now() - statusAt > 600000) publishStatus(true);
    }, 60000);
    if (SELFTEST) require('./test/selftest').run({ port, pass: config.pass, dryLines, getCtrl: () => ctrl, app, getStatus: () => buildStatus(true), hostJs: (code) => win.webContents.executeJavaScript(code) });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    sendStatus(false); // la page « Reveiller » n'affiche plus le PC comme disponible
    releaseAll();
    if (tunnelProc) tunnelProc.kill();
    if (helper) { try { helper.stdin.end('q\n'); } catch { /* deja ferme */ } }
  });
}
