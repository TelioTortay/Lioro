// Réglages d'un morceau : nom, timecode de départ, cadence, source du timecode (générateur
// ou LTC enregistré), pré-roll ; média principal (canaux joués, canal du LTC enregistré), fichier LTC séparé
// et vidéo liée (avec son décalage).

import { useEffect, useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { tr } from '../../shared/i18n/messages';
import { detectTempo } from '../../shared/tempo';
import { formatClock, formatTcAt, realFps } from '../../shared/timecode';
import { playPosition } from '../clock';
import { effectiveAudio, FRAME_RATES, type FrameRate, type LtcAnalysis, type Track, type TrackAudio } from '../../shared/types';
import { IconFolder, IconVideo } from '../icons';
import { api, autoAlignVideo, checkStriped, resetMedia, setState, updateShow, updateTrack, useStore } from '../store';
import { PEAK_STRIDE, QUANTILES, waveLayer, WAVE_COLOR, type WaveMode } from '../wave';
import { NumberInput, Select, TcFields, useDpr } from './ui';
import { VIDEO_RE } from './VideoView';

const PREROLLS = [0, 1, 2, 3, 5, 10];

/** Waveform d'un canal du média (ou des deux), en bleu s'il porte le LTC, grisée s'il n'est pas joué. */
function MiniWave({ peaks, pps, mode, look, tag }: { peaks: Int8Array | null; pps: number; mode: WaveMode; look: 'audio' | 'ltc' | 'off'; tag?: string }) {
  const c = useRef<HTMLCanvasElement>(null);
  const dpr = useDpr();
  useEffect(() => {
    const cv = c.current;
    if (!cv) return;
    const w = cv.clientWidth;
    const h = cv.clientHeight;
    cv.width = w * dpr;
    cv.height = h * dpr;
    const g = cv.getContext('2d')!;
    g.clearRect(0, 0, cv.width, cv.height);
    if (!peaks || !w) return;
    const dur = peaks.length / PEAK_STRIDE / pps;
    const color = look === 'ltc' ? '#38bdf8' : look === 'off' ? '#3a3a44' : WAVE_COLOR;
    g.drawImage(waveLayer({ peaks, pps, mode, t0: 0, spp: dur / w, w, h, dpr, amp: (h / 2 - 3) * (look === 'ltc' ? 0.45 : 1), color }), 0, 0);
  }, [peaks, mode, look, dpr]);
  return (
    <div class={`mini-wave-wrap ${look}`}>
      <canvas class="mini-wave" ref={c} />
      {tag && <span class="mini-tag">{tag}</span>}
    </div>
  );
}

/** Niveau (0..1, 75 % des échantillons) des canaux joués, pour la détection du tempo. */
function levelOf(peaks: Int8Array, audio: TrackAudio): Float32Array {
  const n = Math.floor(peaks.length / PEAK_STRIDE);
  const Q = QUANTILES.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = peaks[PEAK_STRIDE * i + 5] / 127;
    const r = peaks[PEAK_STRIDE * i + 5 + Q] / 127;
    out[i] = audio === 'left' ? l : audio === 'right' ? r : (l + r) / 2;
  }
  return out;
}

const fmtBpm = (b: number) => T.num(Number.isInteger(b) ? b : b.toFixed(2));
const fmtFps = (f: FrameRate) => (f === 29.97 ? '29.97 DF' : `${f} fps`);

/** Tempo du morceau : grille sur la timeline, aimantation des cues, piste de clic. */
function TempoSection({ track, peaks, pps, set }: { track: Track; peaks: Int8Array | null; pps: number; set: (p: Partial<Track>, coalesce?: string) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const taps = useRef<number[]>([]);
  const tempo = track.tempo;
  const detect = () => {
    if (!peaks) return setNote(T.tempo.notDecoded);
    const r = detectTempo(levelOf(peaks, effectiveAudio(track)), pps);
    if (!r) return setNote(T.tempo.noRhythm);
    // premier temps : le plus proche du début du média
    const len = 60 / r.bpm;
    set({ tempo: { bpm: r.bpm, offset: r.offset - Math.floor(r.offset / len) * len, beats: tempo?.beats ?? 4 } });
    setNote(
      r.confidence < 0.4
        ? T.tempo.unsure(fmtBpm(r.bpm))
        : T.tempo.found(fmtBpm(r.bpm)),
    );
  };
  const tap = () => {
    const t = performance.now();
    const a = taps.current.filter((x) => t - x < 2500);
    a.push(t);
    taps.current = a;
    if (a.length < 3) return setNote(T.tempo.tapping(a.length));
    const bpm = Math.round((60000 * (a.length - 1)) / (a[a.length - 1] - a[0]) * 10) / 10;
    set({ tempo: { bpm, offset: tempo?.offset ?? 0, beats: tempo?.beats ?? 4 } }, `tap:${track.id}`);
    setNote(T.tempo.tapped(fmtBpm(bpm), a.length));
  };
  return (
    <>
      <div class="te-section-title">
        {T.tempo.title}
        {tempo ? T.editor.colon : ''}
        {tempo && (
          <b>
            {fmtBpm(tempo.bpm)} BPM · {tempo.beats}/4
          </b>
        )}
      </div>
      <div class="te-tempo">
        {tempo ? (
          <>
            <label class="te-cell">
              <span class="te-cell-label">BPM</span>
              <span class="te-bpm">
                <NumberInput value={tempo.bpm} min={20} max={400} step={0.01} width={84} onChange={(bpm) => set({ tempo: { ...tempo, bpm } }, `bpm:${track.id}`)} />
                <button class="mini" title={T.tempo.half} onClick={() => set({ tempo: { ...tempo, bpm: Math.max(20, tempo.bpm / 2) } })}>
                  ÷2
                </button>
                <button class="mini" title={T.tempo.double} onClick={() => set({ tempo: { ...tempo, bpm: Math.min(400, tempo.bpm * 2) } })}>
                  ×2
                </button>
              </span>
            </label>
            <label class="te-cell">
              <span class="te-cell-label">{T.tempo.bar}</span>
              <Select<number> value={tempo.beats} options={[2, 3, 4, 5, 6, 7].map((b) => ({ value: b, label: T.tempo.beats(b) }))} onChange={(beats) => set({ tempo: { ...tempo, beats } })} />
            </label>
            <div class="te-cell">
              <span class="te-cell-label">{T.tempo.firstBeat}</span>
              <span class="mono te-tempo-tc">{formatTcAt(tempo.offset, track.tcStart, track.fps)}</span>
            </div>
            <div class="te-actions">
              <button title={T.tempo.alignHint} onClick={() => set({ tempo: { ...tempo, offset: Math.max(-track.preRoll, playPosition()) } })}>
                {T.tempo.align}
              </button>
              <button onClick={detect}>{T.tempo.detect}</button>
              <button onClick={tap} title={T.tempo.tapHint}>
                {T.tempo.tap}
              </button>
              <button class="danger-btn" onClick={() => (set({ tempo: null }), setNote(null))}>
                {T.remove}
              </button>
            </div>
          </>
        ) : (
          <div class="te-actions">
            <button onClick={detect} disabled={!peaks}>
              {T.tempo.detectTempo}
            </button>
            <button onClick={() => set({ tempo: { bpm: 120, offset: 0, beats: 4 } })}>{T.tempo.enter}</button>
            <button onClick={tap}>{T.tempo.tap}</button>
            <span class="muted te-tempo-hint">{T.tempo.hint}</span>
          </div>
        )}
      </div>
      {note && <p class="te-note">{note}</p>}
    </>
  );
}

export function TrackEditor() {
  const id = useStore((s) => s.editTrack);
  const track = useStore((s) => s.show.tracks.find((t) => t.id === s.editTrack) ?? null);
  const media = useStore((s) => (id ? s.media[id] : undefined));
  const ltc = useStore((s) => (id ? s.ltc[id] : undefined));
  const count = useStore((s) => s.show.tracks.length);
  const [detect, setDetect] = useState<{ left?: LtcAnalysis; right?: LtcAnalysis }>({});
  const [videoDrop, setVideoDrop] = useState(false);
  const [ltcWave, setLtcWave] = useState<{ peaks: Int8Array | null; pps: number; duration: number } | null>(null);

  // recherche d'un LTC enregistré sur chaque canal (pour le proposer)
  const ready = media?.state === 'ready';
  useEffect(() => {
    setDetect({});
    if (!track?.media || !ready) return;
    let live = true;
    const file = track.media;
    void Promise.all([api.analyzeLtc(file, 'left'), api.analyzeLtc(file, 'right')]).then(([left, right]) => live && setDetect({ left, right }));
    return () => void (live = false);
  }, [id, track?.media, ready]);

  // waveform du fichier LTC séparé, une fois décodé (la lecture du LTC le décode)
  const ltcFile = track?.ltcFile ?? null;
  const ltcRead = !!ltc;
  useEffect(() => {
    setLtcWave(null);
    if (!ltcFile) return;
    let live = true;
    void api.mediaInfo(ltcFile).then((i) => live && i.cached && setLtcWave({ peaks: i.peaks, pps: i.pps, duration: i.duration }));
    return () => void (live = false);
  }, [ltcFile, ltcRead]);

  if (!id || !track) return null;

  const set = (patch: Partial<Track>, coalesce?: string) => {
    updateTrack(id, (t) => ({ ...t, ...patch }), coalesce);
    checkStriped();
  };
  const close = () => setState({ editTrack: null });
  const striped = track.tcSource === 'striped';
  const audio = effectiveAudio(track);
  const found = (['left', 'right'] as const).find((ch) => detect[ch]?.ok);
  const fps = realFps(track.fps);

  const setLtcChannel = (ch: Track['ltcChannel']) =>
    set(ch === 'none' ? { ltcChannel: 'none', ltcFile: null, tcSource: 'generator' } : { ltcChannel: ch, ltcFile: null, tcSource: 'striped' });
  const pickLtcFile = async () => {
    const [p] = await api.pickMedia(false);
    if (p) set({ ltcFile: p, ltcChannel: 'none', tcSource: 'striped' });
  };
  const ltcWhere = track.ltcFile ? T.editor.whereFile(ltc?.channel) : T.editor.whereChannel(track.ltcChannel as 'left' | 'right');

  const pickVideo = async () => {
    const [p] = await api.pickMedia(false, 'video');
    if (p) set({ video: p });
  };

  const peaks = media?.peaks ?? null;
  const pps = media?.pps ?? 200;
  const lookOf = (ch: 'left' | 'right'): 'audio' | 'ltc' | 'off' => (track.ltcChannel === ch ? 'ltc' : audio === 'stereo' || audio === ch ? 'audio' : 'off');

  return (
    <div class="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="modal track-editor" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <div class="te-grid">
          <label class="te-field te-name">
            <span>{T.name}</span>
            <input value={track.name} onInput={(e) => set({ name: (e.target as HTMLInputElement).value }, `name:${id}`)} />
          </label>
          <div class={`te-field ${striped ? 'locked' : ''}`} title={striped ? T.editor.readFromLtc : undefined}>
            <span>{T.editor.start}</span>
            <TcFields value={track.tcStart} fps={track.fps} onChange={(v) => !striped && set({ tcStart: v })} />
          </div>
          <label class="te-field">
            <span>{T.frameRate}</span>
            <Select<FrameRate> disabled={striped} value={track.fps} options={FRAME_RATES.map((f) => ({ value: f, label: fmtFps(f) }))} onChange={(fps) => set({ fps })} />
          </label>
          <label class="te-field">
            <span>{T.editor.source}</span>
            <Select<Track['tcSource']>
              value={track.tcSource}
              options={[
                { value: 'generator', label: T.editor.generator },
                { value: 'striped', label: T.editor.striped, disabled: track.ltcChannel === 'none' && !track.ltcFile },
              ]}
              onChange={(tcSource) => set({ tcSource })}
            />
          </label>
          <label class="te-field">
            <span>{T.preRoll}</span>
            <Select<number> value={track.preRoll} options={[...new Set([...PREROLLS, track.preRoll])].sort((a, b) => a - b).map((p) => ({ value: p, label: p ? `${T.num(p)} s` : T.editor.none }))} onChange={(preRoll) => set({ preRoll })} />
          </label>
        </div>

        <div class="te-media">
          <div class="te-cols">
            <span>{T.editor.media}</span>
            <span>{T.editor.played}</span>
            <span>{T.editor.striped}</span>
            <span />
          </div>

          {/* média principal */}
          <div class="te-section-title">
            {T.editor.main}
            <b>{track.media ? track.media.split(/[\\/]/).pop() : T.editor.noFile}</b>
            {media?.state === 'missing' && <em class="err-text">{T.editor.missing}</em>}
            {media?.state === 'decoding' && <em class="muted">{T.editor.decoding}</em>}
            <span class="muted te-dur">{track.duration ? T.editor.endsAt(formatClock(track.duration), formatTcAt(track.duration, track.tcStart, track.fps)) : ''}</span>
          </div>
          <div class="te-row">
            <div class="te-waves">
              <MiniWave peaks={peaks} pps={pps} mode="left" look={lookOf('left')} tag={track.ltcChannel === 'left' ? T.editor.leftLtc : T.editor.left} />
              <MiniWave peaks={peaks} pps={pps} mode="right" look={lookOf('right')} tag={track.ltcChannel === 'right' ? T.editor.rightLtc : T.editor.right} />
            </div>
            <div class="te-cell">
              <Select<TrackAudio>
                value={audio}
                disabled={track.ltcChannel !== 'none'}
                options={[
                  { value: 'stereo', label: T.editor.stereo },
                  { value: 'left', label: T.editor.leftOnly },
                  { value: 'right', label: T.editor.rightOnly },
                ]}
                onChange={(a) => set({ audio: a })}
              />
              <small class="muted">{track.ltcChannel !== 'none' ? T.editor.carriesLtc[track.ltcChannel] : audio === 'stereo' ? '' : T.editor.bothSides}</small>
            </div>
            <div class="te-cell">
              <Select<Track['ltcChannel'] | 'file'>
                value={track.ltcFile ? 'file' : track.ltcChannel}
                options={[
                  { value: 'none', label: T.editor.noLtc },
                  { value: 'left', label: T.editor.leftChannel },
                  { value: 'right', label: T.editor.rightChannel },
                  { value: 'file', label: T.editor.separate },
                ]}
                onChange={(v) => (v === 'file' ? void pickLtcFile() : setLtcChannel(v))}
              />
              {track.ltcChannel === 'none' && !track.ltcFile && found && (
                <button class="link-btn" onClick={() => setLtcChannel(found)}>
                  {T.editor.ltcFound(found, detect[found]!.tcStart!, fmtFps(detect[found]!.fps!))}
                </button>
              )}
            </div>
            <div class="te-actions">
              <button
                onClick={async () => {
                  const [p] = await api.pickMedia(false);
                  if (!p) return;
                  set({ media: p, duration: 0 });
                  resetMedia(id);
                }}
              >
                <IconFolder size={15} /> {track.media ? T.replace : T.editor.choose}
              </button>
              {track.media && <button onClick={() => api.reveal(track.media!)}>{T.reveal}</button>}
            </div>
          </div>
          {/* fichier qui ne porte que le LTC */}
          {track.ltcFile && (
            <>
              <div class="te-section-title">
                {T.editor.ltcFile}
                <b>{track.ltcFile.split(/[\\/]/).pop()}</b>
                {ltc && !ltc.ok && ltc.message.k === 'media.missing' && <em class="err-text">{T.editor.missing}</em>}
                {striped && !ltc && <em class="muted">{T.editor.reading}</em>}
                <span class="muted te-dur">
                  {ltcWave ? `${formatClock(ltcWave.duration)}${track.duration && Math.abs(ltcWave.duration - track.duration) > 1 ? T.editor.mediaDur(formatClock(track.duration)) : ''}` : ''}
                </span>
              </div>
              <div class="te-row te-ltcfile">
                <div class="te-waves">
                  <MiniWave peaks={ltcWave?.peaks ?? null} pps={ltcWave?.pps ?? 200} mode={ltc?.channel ?? 'left'} look="ltc" tag={ltc?.channel === 'right' ? T.editor.rightLtc : T.editor.leftLtc} />
                </div>
                <div class="te-cell te-ltcfile-text">
                  <small class="muted">{T.editor.ltcAligned} {striped ? '' : T.editor.ltcUnused}</small>
                </div>
                <div class="te-actions">
                  <button onClick={pickLtcFile}>
                    <IconFolder size={15} /> {T.replace}
                  </button>
                  <button onClick={() => api.reveal(track.ltcFile!)}>{T.reveal}</button>
                  <button class="danger-btn" onClick={() => set({ ltcFile: null, tcSource: 'generator' })}>
                    {T.remove}
                  </button>
                </div>
              </div>
            </>
          )}
          {striped && (
            <p class={`te-note ${ltc && !ltc.ok ? 'err' : ''}`}>
              {!ltc
                ? T.editor.readingLtc
                : ltc.ok
                  ? T.editor.ltcRead(ltcWhere, ltc.tcStart!, fmtFps(ltc.fps!), ltc.frames ?? 0, tr(ltc.message), Math.abs(ltc.phaseMs ?? 0) >= 1 ? Math.round(ltc.phaseMs!) : 0)
                  : T.editor.ltcBad(ltcWhere, tr(ltc.message))}
            </p>
          )}

          {/* vidéo liée */}
          <div class="te-section-title">
            {T.editor.video}
            {track.video ? T.editor.colon : ''}
            {track.video && <b>{track.video.split(/[\\/]/).pop()}</b>}
          </div>
          {track.video ? (
            <div class="te-row te-video">
              <div class="te-video-name">
                <IconVideo size={16} />
                <span class="muted">{T.editor.videoHint}</span>
              </div>
              <div class="te-cell">
                <span class="te-cell-label">{T.editor.offset}</span>
                <NumberInput value={Math.round(track.videoOffset * fps)} step={1} width={70} suffix={T.framesUnit} onChange={(v) => set({ videoOffset: v / fps })} />
              </div>
              <div class="te-cell">
                <span class="te-cell-label">{T.editor.align}</span>
                <button title={T.video.alignHint} onClick={() => void autoAlignVideo(track.id)}>
                  {T.video.autoAlign}
                </button>
              </div>
              <div class="te-actions">
                <button onClick={pickVideo}>
                  <IconFolder size={15} /> {T.replace}
                </button>
                <button onClick={() => api.reveal(track.video!)}>{T.reveal}</button>
                <button class="danger-btn" onClick={() => set({ video: null, videoOffset: 0 })}>
                  {T.remove}
                </button>
              </div>
            </div>
          ) : (
            <button
              class={`te-drop ${videoDrop ? 'over' : ''}`}
              onClick={pickVideo}
              onDragOver={(e) => {
                e.preventDefault();
                setVideoDrop(true);
              }}
              onDragLeave={() => setVideoDrop(false)}
              onDrop={(e) => {
                e.preventDefault();
                setVideoDrop(false);
                const f = Array.from(e.dataTransfer?.files ?? []).find((x) => VIDEO_RE.test(x.name));
                const p = f && api.pathForFile(f);
                if (p) set({ video: p });
              }}
            >
              {T.editor.dropVideo}
            </button>
          )}

          <TempoSection track={track} peaks={peaks} pps={pps} set={set} />

          {track.preRoll > 0 && (
            <p class="te-note">
              {T.editor.preRollNote(formatTcAt(-track.preRoll, track.tcStart, track.fps), track.preRoll)}
            </p>
          )}
        </div>
        <div class="modal-foot">
          {count > 1 && (
            <button
              class="te-all"
              title={T.editor.applyHint}
              onClick={async () => {
                if (!(await api.confirm(T.editor.applyAsk, T.editor.applyDetail(T.rate(track.fps), track.preRoll, count)))) return;
                updateShow((s) => ({ ...s, tracks: s.tracks.map((t) => ({ ...t, fps: t.tcSource === 'striped' ? t.fps : track.fps, preRoll: track.preRoll })) }));
              }}
            >
              {T.editor.apply}
            </button>
          )}
          <button class="primary" onClick={close}>
            {T.ok}
          </button>
        </div>
      </div>
    </div>
  );
}
