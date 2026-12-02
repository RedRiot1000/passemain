#!/usr/bin/env python3
# PasseMain - relais de reveil.
# Tourne sur un vieux telephone Android (dans Termux) laisse branche sur le Wi-Fi de la maison.
# Il attend l'ordre « reveil » envoye depuis la page Reveiller, puis envoie au PC le signal
# Wake-on-LAN sur le reseau local. Rien d'autre : il ne peut ni lire ni piloter quoi que ce soit.
#
#   python reveil.py           lance le relais (pose les questions au premier lancement)
#   python reveil.py --test    envoie tout de suite le signal de reveil, sans attendre d'ordre
#   python reveil.py --reset   efface les reglages (adresse du PC et lien)
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.request

CONF = os.environ.get('PASSEMAIN_REVEIL_CONF') or os.path.expanduser('~/.passemain-reveil.json')
SERVER = 'https://ntfy.sh'  # service public gratuit qui transporte l'ordre jusqu'au telephone
PAGE = 'https://redriot1000.github.io/passemain/reveil.html'


def clean_mac(text):
    digits = re.sub(r'[^0-9a-fA-F]', '', text or '')
    return digits.upper() if len(digits) == 12 else None


def setup():
    print('\n=== Premier reglage du relais de reveil ===\n')
    print("Dans la fenetre PasseMain du PC (cable Ethernet branche), regarde la ligne")
    print("« Adresse a donner au telephone relais ». Elle ressemble a  A1:B2:C3:D4:E5:F6\n")
    mac = None
    while not mac:
        mac = clean_mac(input('Adresse du PC : '))
        if not mac:
            print("  Il faut 12 caracteres (chiffres et lettres de A a F). Recommence.")
    abc = 'abcdefghjkmnpqrstuvwxyz23456789'
    conf = {'mac': mac, 'code': ''.join(secrets.choice(abc) for _ in range(22))}
    with open(CONF, 'w') as f:
        json.dump(conf, f)
    return conf


def load():
    try:
        with open(CONF) as f:
            conf = json.load(f)
        if clean_mac(conf.get('mac')) and re.fullmatch(r'[a-z0-9]{16,40}', conf.get('code', '')):
            return conf
    except (OSError, ValueError):
        pass
    return setup()


def broadcasts():
    out = ['255.255.255.255']
    try:  # adresse de diffusion du reseau Wi-Fi (aucun paquet n'est envoye par ce connect)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('192.0.2.1', 9))
        ip = s.getsockname()[0]
        s.close()
        out.append(ip.rsplit('.', 1)[0] + '.255')
    except OSError:
        pass
    return out


def wake(mac):
    packet = b'\xff' * 6 + bytes.fromhex(mac) * 16
    sent = 0
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    for _ in range(3):
        for addr in broadcasts():
            for port in (9, 7):
                try:
                    s.sendto(packet, (addr, port))
                    sent += 1
                except OSError:
                    pass
        time.sleep(0.3)
    s.close()
    return sent > 0


def say(topic, text):
    try:
        req = urllib.request.Request(f'{SERVER}/{topic}', data=text.encode('utf-8'), method='POST',
                                     headers={'User-Agent': 'passemain-reveil'})
        urllib.request.urlopen(req, timeout=10).close()
    except OSError:
        pass


def install_autostart():
    # Relance le relais tout seul quand le telephone redemarre (il faut l'appli Termux:Boot).
    if not os.path.isdir(os.path.expanduser('~/.termux')) and 'com.termux' not in os.environ.get('PREFIX', ''):
        return
    boot = os.path.expanduser('~/.termux/boot')
    try:
        os.makedirs(boot, exist_ok=True)
        path = os.path.join(boot, 'passemain-reveil.sh')
        with open(path, 'w') as f:
            f.write('#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\npython "%s" >> "$HOME/reveil.log" 2>&1\n'
                    % os.path.abspath(__file__))
        os.chmod(path, 0o755)
    except OSError:
        pass


def listen(conf):
    topic = 'pm-' + conf['code']
    since = str(int(time.time()))
    seen = set()
    last_wake = 0.0
    wait = 2
    while True:
        try:
            req = urllib.request.Request(f'{SERVER}/{topic}/json?since={since}', headers={'User-Agent': 'passemain-reveil'})
            with urllib.request.urlopen(req, timeout=120) as r:
                wait = 2
                for line in r:
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        continue
                    if ev.get('event') != 'message' or ev.get('id') in seen:
                        continue
                    seen.add(ev.get('id'))
                    since = ev.get('id') or since
                    if ev.get('message', '').strip() != 'reveil':
                        continue
                    if time.time() - last_wake < 8:
                        continue  # plusieurs clics d'affilee : un seul envoi
                    last_wake = time.time()
                    ok = wake(conf['mac'])
                    stamp = time.strftime('%H:%M:%S')
                    print(f'[{stamp}] ordre recu, signal de reveil ' + ('envoye' if ok else 'IMPOSSIBLE A ENVOYER (Wi-Fi ?)'), flush=True)
                    say(topic + '-etat', 'ok' if ok else 'echec')
        except KeyboardInterrupt:
            print('\nRelais arrete.')
            return
        except Exception:
            pass  # coupure reseau : on retente, de plus en plus espace
        time.sleep(wait)
        wait = min(wait * 2, 60)


def main():
    if '--reset' in sys.argv:
        try:
            os.remove(CONF)
        except OSError:
            pass
        print('Reglages effaces.')
        return
    conf = load()
    if '--test' in sys.argv:
        print('Signal de reveil envoye.' if wake(conf['mac']) else "Impossible d'envoyer le signal (Wi-Fi ?).")
        return
    try:
        subprocess.run(['termux-wake-lock'], timeout=5)  # empeche Android d'endormir le relais
    except (OSError, subprocess.SubprocessError):
        pass
    install_autostart()
    mac = ':'.join(conf['mac'][i:i + 2] for i in range(0, 12, 2))
    print('\n=== Relais de reveil PasseMain ===')
    print(f'PC a reveiller : {mac}')
    print('\nLien a epingler dans Discord (garde-le dans le groupe) :\n')
    print(f'  {PAGE}#{conf["code"]}\n')
    print('Le relais attend les ordres. Laisse Termux ouvert et le telephone branche.\n', flush=True)
    listen(conf)


if __name__ == '__main__':
    main()
