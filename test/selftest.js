// Test automatique sans fenetre visible : npm run selftest
// Ouvre deux joueurs caches sur la page, verifie la video, la prise de main unique,
// le passage des touches (mode a blanc : rien n'est reellement envoye au PC) et le filtrage.
const { BrowserWindow } = require('electron');

exports.run = async function run({ port, pass, dryLines, getCtrl, app, hostJs, getStatus }) {
  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'OK  ' : 'ECHEC'} ${name}${detail ? ' - ' + detail : ''}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; };

  const open = async (name, usePass) => {
    const w = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
    await w.loadURL(`http://127.0.0.1:${port}/#${usePass}`);
    await w.webContents.executeJavaScript(`PM.join(${JSON.stringify(name)})`);
    return w;
  };
  const js = (w, code) => w.webContents.executeJavaScript(code);
  const info = (w) => js(w, 'PM.info()');

  try {
    const bad = await open('Intrus', 'mauvais-mot-de-passe');
    await sleep(1500);
    check('mauvais mot de passe refuse', (await info(bad)).id === null);
    bad.destroy();

    const a = await open('Alice', pass);
    const b = await open('Bob', pass);
    check('Alice connectee', await until(async () => (await info(a)).id !== null, 5000));
    check('Bob connecte', await until(async () => (await info(b)).id !== null, 5000));

    const videoOk = await until(async () => (await info(a)).frames > 5 && (await info(b)).frames > 5, 20000);
    const ia = await info(a), ib = await info(b);
    check('video recue par les deux', videoOk, `Alice ${ia.w}x${ia.h} ${ia.codec}, Bob ${ib.w}x${ib.h}`);
    check('canal des touches ouvert', ia.dc === 'open' && ib.dc === 'open', `${ia.dc}/${ib.dc}`);

    // Sans la main, rien ne passe.
    await js(a, `PM.raw(['k','KeyE',1]); PM.raw(['k','KeyE',0])`);
    await sleep(400);
    check('touches ignorees sans la main', dryLines.length === 0, dryLines.join(' | '));

    await js(a, 'PM.take()');
    check('Alice prend la main', await until(() => getCtrl() === ia.id, 3000));
    await js(b, 'PM.take()');
    await sleep(500);
    check('Bob ne peut pas la prendre en meme temps', getCtrl() === ia.id);

    dryLines.length = 0;
    await js(a, `PM.raw(['m',12,-7]); PM.raw(['k','KeyE',1]); PM.raw(['k','KeyE',0]); PM.raw(['b',0,1]); PM.raw(['b',0,0]); PM.raw(['w',-1]); PM.raw(['k','ArrowUp',1])`);
    await js(b, `PM.raw(['k','KeyZ',1])`);
    await sleep(600);
    const expected = ['m 12 -7', 'k 18 0 1', 'k 18 0 0', 'b 0 1', 'b 0 0', 'w -120', 'k 72 1 1'];
    check('touches et souris d\'Alice transmises', JSON.stringify(dryLines) === JSON.stringify(expected), dryLines.join(' | '));

    // La qualite monte pour celui qui a la main.
    const hi = await until(async () => (await info(a)).h >= 700, 8000);
    // Bob monte par paliers jusqu'a 360p selon le debit estime, et seulement si l'ecran bouge :
    // on verifie juste qu'il reste sous le plafond. Attente courte, sinon Alice perd la main (inactivite).
    await until(async () => (await info(b)).h >= 300, 8000);
    const qa = await info(a), qb = await info(b);
    check('image pleine qualite pour Alice, allegee pour Bob', hi && qb.h > 0 && qb.h <= 360, `Alice ${qa.w}x${qa.h} ${qa.fps}i/s, Bob ${qb.w}x${qb.h} ${qb.fps}i/s`);

    // Le joueur choisit sa qualite : le PC doit regler l'envoi en consequence (debit plafond 3,5 Mb/s en 540p).
    const cap = (id) => hostJs(`peers.get('${id}').sender.getParameters().encodings[0].maxBitrate`);
    const capDefault = await cap(ia.id);
    await js(a, 'PM.quality(540)');
    const q540 = await until(async () => (await cap(ia.id)) === 3500000, 4000);
    await js(a, 'PM.quality(1080)');
    const q1080 = await until(async () => (await cap(ia.id)) === 10000000, 4000);
    await js(a, 'PM.quality(0)');
    const qBack = await until(async () => (await cap(ia.id)) === capDefault, 4000);
    const hostQ = await hostJs('quality'); // reglage par defaut choisi dans la fenetre de l'hote sur ce PC
    const expectedCap = hostQ >= 1080 ? 10000000 : 6000000;
    check('choix de qualite par le joueur applique', capDefault === expectedCap && q540 && q1080 && qBack, `defaut ${capDefault} pour un reglage hote ${hostQ}p`);
    check('le choix d\'un spectateur ne change rien pour lui', (await js(b, 'PM.quality(1080)'), await sleep(500), await cap(ib.id)) === 600000);

    // Mesures du PC partage envoyees a celui qui pilote, et texte a copier sans erreur.
    check('mesures du PC recues par Alice', await until(async () => (await js(a, 'PM.hs()')) !== null, 7000));
    console.log('     capture : ' + JSON.stringify(await hostJs(`(async () => { const st = await peers.get('${ia.id}').pc.getStats(); let o = { reglage: track.getSettings().frameRate }; st.forEach((r) => { if (r.type === 'media-source' && r.kind === 'video') { o.fps = r.framesPerSecond; o.w = r.width; o.h = r.height; } }); return o; })()`)));
    console.log('     tampon chez Alice : ' + (await js(a, 'PM.buf()')) + ' ms');
    check('panneau de mesures lisible', (await js(a, 'PM.diag()')).includes('PasseMain - mesures'));

    // Pointeur : le spectateur montre un endroit, tout le monde le voit ; celui qui pilote ne peut pas en envoyer.
    await js(b, 'PM.ping(0.25, 0.75)');
    await js(a, 'PM.ping(0.5, 0.5)');
    await js(b, 'PM.ping(2, 0.5)');
    await sleep(600);
    check('pointeur du spectateur vu par les deux', (await js(a, 'PM.pings()')) === 1 && (await js(b, 'PM.pings()')) === 1);
    check('repere place au bon endroit', await js(a, `(() => { const p = document.querySelector('.ping'); const s = document.getElementById('stage').getBoundingClientRect(); return !!p && Math.abs(parseFloat(p.style.left) / s.width - 0.25) < 0.26 && p.textContent === 'Bob'; })()`));

    // Etat publie pour la page « Reveiller ».
    const st = getStatus();
    check('etat du PC : allume, 2 connectes, Alice a la main', st.on === true && st.n === 2 && st.ctrl === 'Alice' && st.gameName === 'Jeu de test' && st.link === undefined, JSON.stringify(st));

    // Chat : Bob ecrit, tout le monde le lit, Alice (qui pilote) le voit pose sur son image.
    await js(b, `PM.chat('  la porte de gauche <b>stp</b>  ')`);
    await sleep(600);
    await js(b, `PM.chat('')`);
    await js(a, `PM.chat('ok')`);
    await sleep(600);
    check('chat recu par les deux', (await js(a, 'PM.chats()')) === 2 && (await js(b, 'PM.chats()')) === 2);
    check('message affiche tel quel, sans etre interprete', (await js(a, 'PM.chatText()')).includes('la porte de gauche <b>stp</b>') && await js(a, `document.querySelector('#chatList b + b') === null`));
    check('celui qui pilote voit le message sur son image', await js(a, `document.querySelectorAll('#chatOver .cmsg').length >= 1 && document.querySelector('#chatOver .cmsg').textContent.includes('Bob')`));
    if (process.env.PM_SNAP) { // captures des deux pages pour relire le rendu (fenetres cachees)
      const fs = require('fs'), path = require('path');
      for (const [n, w] of [['pilote', a], ['spectateur', b]]) {
        try { fs.writeFileSync(path.join(process.env.PM_SNAP, n + '.png'), (await w.capturePage()).toPNG()); } catch (e) { console.log('capture impossible : ' + e.message); }
      }
    }
    const c = await open('Chloe', pass);
    check('celui qui arrive recoit les derniers messages', await until(async () => (await js(c, 'PM.chats()')) === 2, 4000));
    c.destroy();
    await sleep(300);

    // Bouton de l'hote « ne plus demander le mot de passe au reveil » (a blanc : rien n'est change sur ce PC).
    await hostJs(`document.getElementById('wakeLockBtn').click()`);
    await sleep(300);
    await hostJs(`(() => { const b = document.getElementById('netWakeBtn'); b.disabled = false; b.click(); })()`);
    await sleep(300);
    check('bouton reveil depuis la veille', dryLines.includes('NETWAKE'));
    check('bouton reveil sans mot de passe', dryLines.includes('WAKELOCK 0'), dryLines.slice(-3).join(' | '));

    // Combinaisons interdites : Alt+F4, touche Windows.
    dryLines.length = 0;
    await js(a, `PM.raw(['k','AltLeft',1]); PM.raw(['k','F4',1]); PM.raw(['k','MetaLeft',1]); PM.raw(['k','Tab',1])`);
    await sleep(400);
    check('Alt+F4, Alt+Tab et touche Windows bloques', JSON.stringify(dryLines) === JSON.stringify(['k 56 0 1']), dryLines.join(' | '));

    // En rendant la main, tout ce qui etait enfonce est relache (ArrowUp et Alt ici).
    dryLines.length = 0;
    await js(a, 'PM.release()');
    check('Alice rend la main', await until(() => getCtrl() === null, 3000));
    await sleep(300);
    check('touches restees enfoncees relachees', dryLines.includes('k 72 1 0') && dryLines.includes('k 56 0 0'), dryLines.join(' | '));

    await js(b, 'PM.take()');
    check('Bob peut la prendre ensuite', await until(() => getCtrl() === ib.id, 3000));
    // Bouton « Lancer le jeu » : un seul lancement meme si deux joueurs cliquent coup sur coup.
    dryLines.length = 0;
    await js(a, 'PM.launch()');
    await js(b, 'PM.launch()');
    await sleep(600);
    check('lancer le jeu : un seul lancement', JSON.stringify(dryLines) === JSON.stringify(['LAUNCH 1']), dryLines.join(' | '));
    // Redemarrage a distance (a blanc) : annonce a tous, annulable par n'importe qui, puis execute.
    dryLines.length = 0;
    await js(a, 'PM.reboot()');
    check('redemarrage annonce a tout le monde', await until(async () => (await js(b, 'PM.rebootShown()')) && (await js(a, 'PM.rebootShown()')), 1500));
    await js(b, 'PM.reboot(true)');
    await sleep(3000);
    check('redemarrage annule par un autre joueur', !dryLines.includes('REBOOT') && !(await js(a, 'PM.rebootShown()')));
    await js(a, 'PM.reboot()');
    await js(b, 'PM.reboot()');
    check('redemarrage execute une seule fois', await until(() => dryLines.includes('REBOOT'), 4000) && (await sleep(2500), dryLines.filter((l) => l === 'REBOOT').length === 1), dryLines.join(' | '));
    b.destroy();
    check('la main se libere quand Bob part', await until(() => getCtrl() === null, 3000));
    a.destroy();
  } catch (e) {
    check('test interrompu', false, e && e.message);
  }

  const failed = results.filter((r) => !r).length;
  console.log(failed ? `\n${failed} echec(s)` : '\nTout est bon.');
  app.exit(failed ? 1 : 0);
};
