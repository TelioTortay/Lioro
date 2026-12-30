// Processus audio : lancé par le processus principal (utilityProcess d'Electron, ou child_process.fork pour
// les essais). Isolé de l'interface : ni un fichier en cours de décodage, ni un dessin, ni une sauvegarde ne
// peuvent retarder le remplissage des buffers audio ni l'envoi du timecode.

import os from 'node:os';
import type { FromAudio, ToAudio } from '../shared/ipc';
import { AudioEngine } from './engine';

interface ParentPort {
  on(ev: 'message', cb: (e: { data: ToAudio }) => void): void;
  postMessage(m: FromAudio): void;
}
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

const send = (m: FromAudio) => {
  if (parentPort) parentPort.postMessage(m);
  else process.send?.(m);
};

// priorité haute (Windows : sans droits administrateur ; ailleurs, une priorité plus haute demande des droits)
try {
  os.setPriority(0, os.constants.priority.PRIORITY_HIGH);
} catch {
  /* refusé : priorité normale */
}

const engine = new AudioEngine(send);

const onMessage = (m: ToAudio) => {
  try {
    engine.handle(m);
    if (m.t === 'quit') setTimeout(() => process.exit(0), 50);
  } catch (e) {
    send({ t: 'log', message: `Erreur moteur audio : ${(e as Error).stack ?? e}` });
  }
};

if (parentPort) parentPort.on('message', (e) => onMessage(e.data));
else process.on('message', (m) => onMessage(m as ToAudio));

process.on('uncaughtException', (e) => send({ t: 'log', message: `Exception (audio) : ${e.stack ?? e.message}` }));
