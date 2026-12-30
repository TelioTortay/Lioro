// Sous la timeline : bandeau de la prochaine cue (nom, compte à rebours, remplissage avant son passage), puis la
// cue en cours et les fondus.

import { useRef } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { formatIn, upcoming } from '../../shared/lanes';
import { runningFades, visibleCues } from '../../shared/types';
import { playPosition, useFrame, useFrameValue } from '../clock';
import { currentTrack, relinkMedia, useStore } from '../store';
import { currentCueIndex } from './CuePanel';

export function Stage() {
  const track = useStore((s) => currentTrack(s));
  const types = useStore((s) => s.show.cueTypes);
  const span = useStore((s) => s.settings.cues.countdown);
  const media = useStore((s) => (track ? s.media[track.id] : undefined));
  const cues = track ? visibleCues(track.cues, types) : [];
  const idx = useFrameValue(() => currentCueIndex(cues, playPosition()));
  const typeOf = (id: string) => types.find((t) => t.id === id);
  const up = upcoming(cues, cues[idx]?.time ?? -Infinity);
  const next = up?.next;
  const nextT = next && typeOf(next.type);
  const counted = nextT?.countdown !== false;

  // compte à rebours et remplissage écrits à chaque image, hors du rendu
  const band = useRef<HTMLDivElement>(null);
  useFrame(() => {
    const el = band.current;
    if (!el || !next) return;
    const d = next.time - playPosition();
    const armed = counted && d <= span;
    el.classList.toggle('armed', armed);
    const text = counted ? formatIn(d) : '';
    for (const c of el.querySelectorAll('.next-in')) if (c.textContent !== text) c.textContent = text;
    (el.lastElementChild as HTMLElement).style.clipPath = `inset(0 ${armed && span > 0 ? Math.min(100, Math.max(0, (d / span) * 100)) : 100}% 0 0)`;
  });

  const fadeSig = useFrameValue(() =>
    runningFades(cues, playPosition())
      .map((f) => `${f.cue.id}|${formatIn(f.left)}`)
      .join('\n'),
  );
  // recalculés sur les cues actuelles : la signature (image précédente) peut désigner une cue qui n'existe plus
  const fades = fadeSig ? runningFades(cues, playPosition()).reverse().slice(0, 3) : [];
  const bar = useRef<HTMLElement>(null);
  useFrame(() => {
    if (!bar.current) return;
    const f = runningFades(cues, playPosition()).pop();
    bar.current.style.transform = `scaleX(${f ? f.progress : 0})`;
  });

  if (!track)
    return (
      <div class="next-empty">
        <b>{T.noTrack}</b> {T.stage.dropHint}
      </div>
    );

  const cur = cues[idx];
  const lost = !track.media ? T.stage.noFile : media?.state === 'missing' ? T.stage.missing(track.media) : null;
  const content = next && (
    <>
      <span class="next-type">
        {nextT?.name ?? T.noType}
        {next.fade > 0 && T.bandFade(next.fade)}
        {!!up.together.length && T.bandWith(up.together.map((c) => `${c.label || T.noName} (${typeOf(c.type)?.name ?? T.noType})`).join(', '))}
      </span>
      <span class="next-name">{next.label || T.noName}</span>
      <span class="next-in" />
    </>
  );
  return (
    <>
      {lost && (
        <div class="stage-warn">
          <span>{lost}</span>
          <button onClick={() => void relinkMedia(track.id)}>{track.media ? T.stage.find : T.stage.link}</button>
        </div>
      )}
      {next ? (
        <div class="next" ref={band} style={{ '--c': nextT?.color ?? '#888888' }} key={next.id}>
          <div>{content}</div>
          <div class="next-fill" aria-hidden="true">
            {content}
          </div>
        </div>
      ) : (
        <div class="next-empty">{cues.length ? T.noMoreCues : T.stage.noCue}</div>
      )}
      <div class="now">
        {cur && (
          <>
            <span class="muted">{T.current}</span>
            <b>{cur.label || T.noName}</b>
          </>
        )}
        <span class="now-fades">
          {fades.map((f) => (
            <span>
              {T.fadeLeft(f.cue.id === cur?.id ? T.fade : f.cue.label || T.noName, formatIn(f.left))}
            </span>
          ))}
        </span>
        {!!fades.length && <i ref={bar} style={{ '--c': typeOf(fades[0].cue.type)?.color ?? '#888888' }} />}
      </div>
    </>
  );
}
