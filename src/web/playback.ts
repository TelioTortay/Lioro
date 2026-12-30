// Lecture / pause, avec l'option « retour au point de départ à la pause ».

import { isPlaying, playPosition } from './clock';
import { api, getState } from './store';

let playFrom = 0;

export function togglePlay(): void {
  const s = getState();
  if (isPlaying()) {
    api.engine({ t: 'pause' });
    if (s.settings.playback.returnOnPause) api.engine({ t: 'seek', position: playFrom });
  } else {
    playFrom = playPosition();
    api.engine({ t: 'play' });
  }
}
