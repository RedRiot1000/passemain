// Mise a jour automatique depuis GitHub.
// A chaque lancement : regarde la derniere version publiee ; si elle est plus recente,
// telecharge le petit fichier app-update.zip, remplace les fichiers de l'appli et relance.
// Le gros du dossier (moteur Electron, cloudflared) ne change pas, donc ca prend quelques secondes.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const REPO = 'RedRiot1000/passemain';
const ASSET = 'app-update.zip';

function newer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return false;
}

async function check(current) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { 'User-Agent': 'PasseMain', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) return null;
  const j = await r.json();
  const version = String(j.tag_name || '').replace(/^v/, '');
  const asset = (j.assets || []).find((a) => a.name === ASSET);
  if (!asset || !/^\d+\.\d+\.\d+$/.test(version) || !newer(version, current)) return null;
  // Le fichier ne peut venir que du depot officiel.
  if (!String(asset.browser_download_url).startsWith(`https://github.com/${REPO}/releases/download/`)) return null;
  return { version, url: asset.browser_download_url };
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}

async function apply(info, appDir, workDir) {
  const zip = path.join(workDir, ASSET);
  const stage = path.join(workDir, 'maj');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  const r = await fetch(info.url, { headers: { 'User-Agent': 'PasseMain' }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('telechargement refuse');
  fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));

  // tar.exe est fourni avec Windows 10 et 11 et sait ouvrir les .zip.
  await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', stage]);

  // On ne touche a rien si le contenu n'est pas celui annonce.
  const pkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  if (pkg.version !== info.version || !fs.existsSync(path.join(stage, 'main.js'))) throw new Error('contenu inattendu');

  fs.cpSync(stage, appDir, { recursive: true, force: true });
  fs.rmSync(stage, { recursive: true, force: true });
  fs.rmSync(zip, { force: true });
}

// Renvoie la nouvelle version si une mise a jour a ete installee, sinon null.
async function updateIfNeeded(current, appDir, workDir) {
  const info = await check(current);
  if (!info) return null;
  await apply(info, appDir, workDir);
  return info.version;
}

module.exports = { updateIfNeeded, newer };
