// Réglages : cues, morceaux, raccourcis, langue, sortie audio (interfaces et routage des canaux), timecode…

import { useEffect, useState } from 'preact/hooks';
import { LANGS, T, type LangPref } from '../../shared/i18n';
import { msg, tr } from '../../shared/i18n/messages';
import { CONTROL_ACTIONS, FRAME_RATES, type ChannelSource, type FrameRate, type Settings as S } from '../../shared/types';
import { IconClock, IconGlobe, IconKey, IconList, IconNetwork, IconPlug, IconSliders, IconWave } from '../icons';
import { api, getState, setState, toast, updateSettings, useStore, type SettingsSection } from '../store';
import { learnMidi, midiLabel, syncMidi } from '../control';
import { tcInSeconds, useFrameValue } from '../clock';
import { tcOfSeconds } from '../../shared/tcin';
import { formatTc } from '../../shared/timecode';
import { syncMtc } from '../mtc';
import { Dot, Group, NumberInput, Row, Select, Toggle } from './ui';

/** Libellés : `T.settings` (même nom que la rubrique). */
const SECTIONS: { id: SettingsSection; icon: () => preact.JSX.Element; group: 'general' | 'outputs' }[] = [
  { id: 'cues', icon: () => <IconList size={16} />, group: 'general' },
  { id: 'tracks', icon: () => <IconWave size={16} />, group: 'general' },
  { id: 'shortcuts', icon: () => <IconKey size={16} />, group: 'general' },
  { id: 'language', icon: () => <IconGlobe size={16} />, group: 'general' },
  { id: 'audio', icon: () => <IconPlug size={16} />, group: 'outputs' },
  { id: 'timecode', icon: () => <IconClock size={16} />, group: 'outputs' },
  { id: 'web', icon: () => <IconNetwork size={16} />, group: 'outputs' },
  { id: 'control', icon: () => <IconSliders size={16} />, group: 'outputs' },
];

const set = (fn: (s: S) => S) => updateSettings(fn);

export function SettingsModal() {
  const section = useStore((s) => s.settingsOpen);
  const version = useStore((s) => s.version);
  useEffect(() => {
    if (!section) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ settingsOpen: null });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [!!section]);
  if (!section) return null;
  let lastGroup = '';
  return (
    <div class="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setState({ settingsOpen: null })}>
      <div class="modal settings">
        <nav class="set-nav">
          {SECTIONS.map((s) => {
            const head = s.group !== lastGroup ? <div class="set-nav-group">{T.settings[(lastGroup = s.group)]}</div> : null;
            return (
              <>
                {head}
                <button class={`set-nav-item ${section === s.id ? 'active' : ''}`} onClick={() => setState({ settingsOpen: s.id })}>
                  {s.icon()} {T.settings[s.id]}
                </button>
              </>
            );
          })}
          <div class="set-version">Lioro {version}</div>
        </nav>
        <div class="set-body" key={section}>
          {section === 'cues' && <CuesSection />}
          {section === 'tracks' && <TracksSection />}
          {section === 'audio' && <AudioSection />}
          {section === 'timecode' && <TimecodeSection />}
          {section === 'web' && <WebSection />}
          {section === 'control' && <ControlSection />}
          {section === 'shortcuts' && <ShortcutsSection />}
          {section === 'language' && <LanguageSection />}
        </div>
        <button class="set-close" title={T.closeEsc} onClick={() => setState({ settingsOpen: null })}>
          ×
        </button>
      </div>
    </div>
  );
}

function Head({ title, sub }: { title: string; sub: string }) {
  return (
    <div class="set-head">
      <h2>{title}</h2>
      <p>{sub}</p>
    </div>
  );
}

// ---------------------------------------------------------------- langue

function LanguageSection() {
  const lang = useStore((s) => s.settings.ui.language);
  const system = useStore((s) => s.systemLang);
  return (
    <>
      <Head title={T.settings.language} sub={T.settings.languageSub} />
      <Group>
        <Row label={T.settings.languageLabel} hint={T.settings.languageHint}>
          <Select<LangPref>
            value={lang}
            options={[{ value: 'auto', label: T.settings.languageAuto(LANGS[system]) }, ...(Object.keys(LANGS) as (keyof typeof LANGS)[]).map((l) => ({ value: l, label: LANGS[l] }))]}
            onChange={(v) => set((s) => ({ ...s, ui: { ...s.ui, language: v } }))}
          />
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- cues

function CuesSection() {
  const c = useStore((s) => s.settings.cues);
  const types = useStore((s) => s.show.cueTypes);
  const counts = useStore((s) => {
    const m: Record<string, number> = {};
    for (const t of s.show.tracks) for (const q of t.cues) m[q.type] = (m[q.type] ?? 0) + 1;
    return JSON.stringify(m);
  });
  const used = JSON.parse(counts) as Record<string, number>;
  const setC = (patch: Partial<S['cues']>) => set((s) => ({ ...s, cues: { ...s.cues, ...patch } }));
  return (
    <>
      <Head title={T.settings.cues} sub={T.settings.cuesSub} />
      <Group>
        <Row label={T.settings.nameOnCreate} hint={T.settings.nameOnCreateHint}>
          <Toggle on={c.labelOnCreate} onChange={(v) => setC({ labelOnCreate: v })} />
        </Row>
        <Row label={T.settings.countdown}>
          <NumberInput value={c.countdown} min={0} max={60} step={0.5} onChange={(v) => setC({ countdown: v })} suffix="s" />
        </Row>
        <Row label={T.settings.confirmDelete}>
          <Toggle on={c.confirmDelete} onChange={(v) => setC({ confirmDelete: v })} />
        </Row>
        <Row label={T.settings.snap} hint={T.settings.snapHint}>
          <Toggle on={c.snapBeats} onChange={(v) => setC({ snapBeats: v })} />
        </Row>
        <Row label={T.settings.autoScroll}>
          <Toggle on={c.autoScroll} onChange={(v) => setC({ autoScroll: v })} />
        </Row>
        <Row label={T.settings.rowHeight}>
          <Select
            value={c.rowHeight}
            options={[
              { value: 'small', label: T.settings.small },
              { value: 'medium', label: T.settings.medium },
              { value: 'large', label: T.settings.large },
            ]}
            onChange={(v) => setC({ rowHeight: v })}
          />
        </Row>
      </Group>
      <Group title={T.settings.showTypes}>
        <div class="types-summary">
          {types.map((t) => (
            <span class={`cue-btn ${t.visible ? '' : 'hidden-type'}`} style={{ '--c': t.color }}>
              {t.name}
              {used[t.id] ? <span class="muted"> · {used[t.id]}</span> : null}
            </span>
          ))}
        </div>
        <Row label={T.settings.manageLabel} hint={T.settings.manageHint}>
          <button onClick={() => setState({ settingsOpen: null, typesOpen: true })}>{T.settings.manage}</button>
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- morceaux

function TracksSection() {
  const p = useStore((s) => s.settings.playback);
  const setP = (patch: Partial<S['playback']>) => set((s) => ({ ...s, playback: { ...s.playback, ...patch } }));
  return (
    <>
      <Head title={T.settings.tracks} sub={T.settings.tracksSub} />
      <Group title={T.settings.playback}>
        <Row label={T.settings.atEnd}>
          <Select
            value={p.atEnd}
            options={[
              { value: 'stop', label: T.settings.atEndStop },
              { value: 'next', label: T.settings.atEndNext },
              { value: 'play', label: T.settings.atEndPlay },
            ]}
            onChange={(v) => setP({ atEnd: v })}
          />
        </Row>
        {p.atEnd === 'play' && (
          <Row label={T.settings.gap} hint={T.settings.gapHint}>
            <NumberInput value={p.chainGap} min={0} max={120} step={0.5} onChange={(v) => setP({ chainGap: v })} suffix="s" />
          </Row>
        )}
        <Row label={T.settings.returnOnPause}>
          <Toggle on={p.returnOnPause} onChange={(v) => setP({ returnOnPause: v })} />
        </Row>
        <Row label={T.settings.loop}>
          <Toggle on={p.loop} onChange={(v) => setP({ loop: v })} />
        </Row>
        <Row label={T.settings.skip} hint={T.settings.skipHint}>
          <NumberInput value={p.skipFrames} min={1} max={250} onChange={(v) => setP({ skipFrames: Math.round(v) })} suffix={T.framesUnit} />
        </Row>
      </Group>
      <Group title={T.settings.newTracks}>
        <Row label={T.frameRate} hint={T.settings.frameRateHint}>
          <Select<FrameRate> value={p.defaultFps} options={FRAME_RATES.map((f) => ({ value: f, label: f === 29.97 ? '29.97 DF' : `${f} fps` }))} onChange={(v) => setP({ defaultFps: v })} />
        </Row>
        <Row label={T.preRoll}>
          <NumberInput value={p.defaultPreRoll} min={0} max={30} onChange={(v) => setP({ defaultPreRoll: v })} suffix="s" />
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- sortie audio

const SOURCES: ChannelSource[] = ['none', 'left', 'right', 'mono', 'ltc', 'click'];

function AudioSection() {
  const a = useStore((s) => s.settings.audio);
  const devices = useStore((s) => s.devices);
  const status = useStore((s) => s.status);
  const platform = useStore((s) => s.platform);
  const [sel, setSel] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const setA = (patch: Partial<S['audio']>) => set((s) => ({ ...s, audio: { ...s.audio, ...patch } }));
  const setSlot = (i: number, patch: Partial<S['audio']['slots'][number]>) => setA({ slots: a.slots.map((sl, k) => (k === i ? { ...sl, ...patch } : sl)) });

  const refresh = async () => {
    setRefreshing(true);
    const r = await api.refreshDevices();
    setState({ devices: r.devices, interfaces: r.interfaces });
    setRefreshing(false);
  };

  const slot = a.slots[sel];
  const st = status?.slots[sel];
  const dev = devices.find((d) => d.name === slot.device);
  const nch = st?.state === 'ok' ? st.channels : (dev?.outputChannels ?? slot.channels.length);
  const channels = Array.from({ length: Math.min(nch, 64) }, (_, i) => slot.channels[i] ?? 'none');

  const chooseDevice = (name: string | null) => {
    const d = devices.find((x) => x.name === name);
    // première affectation : morceau sur 1-2, LTC sur le dernier canal s'il y en a plus de 2
    const n = d?.outputChannels ?? 0;
    const fresh: ChannelSource[] = Array.from({ length: n }, (_, i) => (i === 0 ? 'left' : i === 1 ? 'right' : 'none'));
    if (n > 2) fresh[n - 1] = 'ltc';
    setSlot(sel, { device: name, enabled: !!name, channels: name === slot.device ? slot.channels : fresh });
  };

  return (
    <>
      <Head title={T.settings.audio} sub={T.settings.audioSub} />
      <div class="slot-tabs">
        {a.slots.map((sl, i) => {
          const s = status?.slots[i];
          return (
            <div class={`slot-tab ${sel === i ? 'active' : ''}`} onClick={() => setSel(i)}>
              <Toggle on={sl.enabled} disabled={!sl.device} onChange={(v) => setSlot(i, { enabled: v })} />
              <span class="slot-name">{sl.device ?? T.settings.none}</span>
              <Dot state={s?.state === 'ok' ? 'ok' : s?.state === 'error' ? 'err' : 'off'} />
            </div>
          );
        })}
      </div>
      <Group title={T.settings.slot(sel + 1)} aside={<button class="link-btn" onClick={refresh} disabled={refreshing}>{refreshing ? T.settings.searching : T.settings.refresh}</button>}>
        <Row
          label={T.settings.iface}
          hint={
            st && slot.device ? (
              <span class={st.state === 'ok' ? 'ok-text' : st.state === 'error' ? 'err-text' : ''}>
                {tr(st.message)}
                {st.state === 'ok' ? T.settings.latency(Math.round(st.latencyMs)) : ''}
              </span>
            ) : undefined
          }
        >
          <Select<string>
            wide
            value={slot.device ?? ''}
            options={[
              { value: '', label: T.settings.none },
              ...devices
                .filter((d) => d.outputChannels > 0)
                .map((d) => ({ value: d.name, label: T.settings.nChannels(d.name, d.outputChannels), disabled: a.slots.some((s, k) => k !== sel && s.device === d.name) })),
              ...(slot.device && !dev ? [{ value: slot.device, label: T.settings.missing(slot.device) }] : []),
            ]}
            onChange={(v) => chooseDevice(v || null)}
          />
        </Row>
        {slot.device &&
          channels.map((src, i) => (
            <Row label={T.settings.channel(i + 1)}>
              <Select<ChannelSource>
                value={src}
                options={SOURCES.map((v) => ({ value: v, label: T.settings.sources[v] }))}
                onChange={(v) => {
                  const ch = channels.slice();
                  ch[i] = v;
                  setSlot(sel, { channels: ch });
                }}
              />
            </Row>
          ))}
      </Group>
      <Group title={T.settings.click}>
        <Row label={T.settings.clickLevel} hint={T.settings.clickHint}>
          <NumberInput value={a.clickDb} min={-60} max={0} step={1} onChange={(v) => set((s) => ({ ...s, audio: { ...s.audio, clickDb: v } }))} suffix="dB" />
        </Row>
      </Group>
      <Group title={T.settings.engine}>
        <Row label={T.settings.sampleRate} hint={T.settings.sampleRateHint}>
          <Select<number> value={a.sampleRate} options={[44100, 48000, 96000].map((r) => ({ value: r, label: `${T.num(r / 1000)} kHz` }))} onChange={(v) => setA({ sampleRate: v })} />
        </Row>
        <Row label={T.settings.buffer} hint={T.settings.bufferHint}>
          <Select<number> value={a.bufferSize} options={[128, 256, 512, 1024, 2048].map((r) => ({ value: r, label: T.settings.samples(r) }))} onChange={(v) => setA({ bufferSize: v })} />
        </Row>
        {platform === 'win32' && (
          <Row label={T.settings.winDriver}>
            <Select
              value={a.windowsApi}
              options={[
                { value: 'wasapi', label: 'WASAPI' },
                { value: 'asio', label: 'ASIO' },
                { value: 'ds', label: 'DirectSound' },
              ]}
              onChange={(v) => {
                setA({ windowsApi: v });
                setTimeout(refresh, 300);
              }}
            />
          </Row>
        )}
        {platform === 'linux' && (
          <Row label={T.settings.linuxDriver} hint={T.settings.linuxDriverHint}>
            <Select
              value={a.linuxApi}
              options={[
                { value: 'system', label: T.settings.linuxSystem },
                { value: 'alsa', label: T.settings.linuxAlsa },
              ]}
              onChange={(v) => {
                setA({ linuxApi: v });
                setTimeout(refresh, 300);
              }}
            />
          </Row>
        )}
        <Row label={T.settings.engineName}>
          <span class="muted">{status?.audioAvailable ? status.audioApi || 'RtAudio' : T.settings.noAudio}</span>
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- timecode

/** Entrée timecode : source, réglages de la source, état et TC reçu. */
function TcInputGroup() {
  const tc = useStore((s) => s.settings.timecode);
  const i = tc.input;
  const devices = useStore((s) => s.devices);
  const midiIns = useStore((s) => s.midiInputs);
  const midiError = useStore((s) => s.midiError);
  const st = useStore((s) => s.status?.tcIn);
  const rate = useStore((s) => s.settings.audio.sampleRate);
  const setI = (patch: Partial<S['timecode']['input']>) => set((s) => ({ ...s, timecode: { ...s.timecode, input: { ...s.timecode.input, ...patch } } }));
  const inputs = devices.filter((d) => d.inputChannels > 0);
  const dev = inputs.find((d) => d.name === i.ltcDevice);
  // liste à jour des interfaces (entrées comprises) ; le moteur en profite pour rouvrir une entrée LTC perdue
  useEffect(() => {
    if (i.source !== 'ltc') return;
    void api.refreshDevices().then((r) => setState({ devices: r.devices, interfaces: r.interfaces }));
  }, [i.source]);
  const tcText = useFrameValue(() => {
    const sec = tcInSeconds();
    const s = getState().status?.tcIn;
    return sec === null || !s ? '' : `${formatTc(tcOfSeconds(sec, s.fps), s.fps)} · ${T.rate(s.fps)}${s.running ? '' : T.settings.stopped}`;
  });
  return (
    <Group title={T.settings.tcIn}>
      <Row
        label={T.settings.source}
        hint={T.settings.sourceHint}
      >
        <Select<S['timecode']['input']['source']>
          value={i.source}
          options={[
            { value: 'off', label: T.settings.none },
            { value: 'artnet', label: 'Art-Net Timecode' },
            { value: 'mtc', label: 'MIDI Timecode (MTC)' },
            { value: 'ltc', label: T.settings.ltcInput },
          ]}
          onChange={(v) => (setI({ source: v }), v === 'mtc' && setTimeout(() => void syncMidi()))}
        />
      </Row>
      {i.source === 'artnet' && (
        <Row label={T.settings.listenPort} hint={T.settings.listenPortHint}>
          <NumberInput value={i.artnetPort} min={1} max={65535} onChange={(v) => setI({ artnetPort: Math.round(v) })} />
        </Row>
      )}
      {i.source === 'mtc' && (
        <Row label={T.settings.midiInput} hint={midiError ? tr(midiError) : midiIns.length ? undefined : T.settings.noMidiInput}>
          <Select<string>
            wide
            value={i.mtcDevice ?? ''}
            options={[{ value: '', label: T.settings.allInputs }, ...midiIns.map((n) => ({ value: n, label: n })), ...(i.mtcDevice && !midiIns.includes(i.mtcDevice) ? [{ value: i.mtcDevice, label: T.settings.missing(i.mtcDevice) }] : [])]}
            onChange={(v) => setI({ mtcDevice: v || null })}
          />
        </Row>
      )}
      {i.source === 'ltc' && (
        <>
          <Row label={T.settings.inputIface} hint={T.settings.inputIfaceHint(rate)}>
            <Select<string>
              wide
              value={i.ltcDevice ?? ''}
              options={[
                { value: '', label: T.settings.none },
                ...inputs.map((d) => ({ value: d.name, label: T.settings.nInputs(d.name, d.inputChannels) })),
                ...(i.ltcDevice && !dev ? [{ value: i.ltcDevice, label: T.settings.missing(i.ltcDevice) }] : []),
              ]}
              onChange={(v) => setI({ ltcDevice: v || null, ltcChannel: 0 })}
            />
          </Row>
          <Row label={T.settings.input}>
            <Select<number>
              value={i.ltcChannel}
              options={Array.from({ length: Math.max(1, dev?.inputChannels ?? i.ltcChannel + 1) }, (_, k) => ({ value: k, label: T.settings.inputN(k + 1) }))}
              onChange={(v) => setI({ ltcChannel: v })}
            />
          </Row>
        </>
      )}
      {i.source !== 'off' && st && (
        <Row label={T.settings.received}>
          <span class={st.state === 'error' ? 'err-text' : ''}>
            <Dot state={st.state === 'error' ? 'err' : st.running ? 'ok' : 'off'} /> <span class="mono">{tcText || '—'}</span>
            <small class="tc-in-msg">{tr(st.message)}</small>
          </span>
        </Row>
      )}
    </Group>
  );
}

function TimecodeSection() {
  const tc = useStore((s) => s.settings.timecode);
  const ifaces = useStore((s) => s.interfaces);
  const status = useStore((s) => s.status);
  const a = tc.artnet;
  const outputs = useStore((s) => s.midiOutputs);
  const mtcStatus = useStore((s) => s.mtcStatus);
  const setT = (patch: Partial<S['timecode']>) => set((s) => ({ ...s, timecode: { ...s.timecode, ...patch } }));
  const setArt = (patch: Partial<S['timecode']['artnet']>) => setT({ artnet: { ...a, ...patch } });
  const ltcChannels = useStore((s) =>
    s.settings.audio.slots
      .map((sl) =>
        sl.enabled
          ? sl.channels
              .map((c, k) => (c === 'ltc' ? T.settings.ltcChannel(sl.device ?? '', k + 1) : null))
              .filter(Boolean)
              .join(', ')
          : '',
      )
      .filter(Boolean)
      .join(T.settings.listSep),
  );
  const [target, setTarget] = useState(a.target === 'broadcast' ? '' : a.target);
  useEffect(() => setTarget(a.target === 'broadcast' ? '' : a.target), [a.target]);
  const ipOk = !target || /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(target);

  return (
    <>
      <Head title={T.settings.timecode} sub={T.settings.timecodeSub} />
      <TcInputGroup />
      <Group title="Art-Net Timecode" aside={<Toggle on={a.enabled} onChange={(v) => setArt({ enabled: v })} />}>
        <Row
          label={T.settings.netIface}
          hint={
            a.enabled && status ? <span class={status.artnet.state === 'ok' ? 'ok-text' : status.artnet.state === 'error' ? 'err-text' : ''}>{tr(status.artnet.message)}</span> : undefined
          }
        >
          <Select<string>
            wide
            value={a.iface ?? ''}
            options={[{ value: '', label: T.settings.auto }, ...ifaces.map((i) => ({ value: i.name, label: `${i.address} (${i.name})` })), ...(a.iface && !ifaces.some((i) => i.name === a.iface) ? [{ value: a.iface, label: T.settings.missing(a.iface) }] : [])]}
            onChange={(v) => setArt({ iface: v || null })}
          />
        </Row>
        <Row label={T.settings.destination} hint={T.settings.destinationHint}>
          <input
            class={`ip-input mono ${ipOk ? '' : 'invalid'}`}
            placeholder="Broadcast"
            value={target}
            onInput={(e) => setTarget((e.target as HTMLInputElement).value.trim())}
            onBlur={() => ipOk && setArt({ target: target || 'broadcast' })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row label={T.settings.udpPort}>
          <NumberInput value={a.port} min={1} max={65535} onChange={(v) => setArt({ port: Math.round(v) })} width={80} />
        </Row>
        <Row label={T.settings.stream} hint={T.settings.streamHint}>
          <NumberInput value={a.stream} min={0} max={255} onChange={(v) => setArt({ stream: Math.round(v) })} />
        </Row>
      </Group>
      <Group title="MIDI Timecode (MTC)" aside={<Toggle on={tc.mtc.enabled} onChange={(v) => (setT({ mtc: { ...tc.mtc, enabled: v } }), setTimeout(() => void syncMtc()))} />}>
        <Row
          label={T.settings.midiOutput}
          hint={tc.mtc.enabled ? tr(mtcStatus) || '…' : T.settings.midiOutputHint}
        >
          <Select<string>
            wide
            value={tc.mtc.device ?? ''}
            options={[{ value: '', label: T.settings.firstOutput }, ...outputs.map((n) => ({ value: n, label: n })), ...(tc.mtc.device && !outputs.includes(tc.mtc.device) ? [{ value: tc.mtc.device, label: T.settings.missing(tc.mtc.device) }] : [])]}
            onChange={(v) => (setT({ mtc: { ...tc.mtc, device: v || null } }), setTimeout(() => void syncMtc()))}
          />
        </Row>
      </Group>
      <Group title={T.settings.ltcGroup}>
        <Row label={T.settings.ltcChannels} hint={T.settings.ltcChannelsHint}>
          <span class={ltcChannels ? '' : 'muted'}>
            <Dot state={status?.ltc.active ? 'ok' : 'off'} /> {ltcChannels || tr(msg('ltc.noChannel'))}{' '}
            <button class="link-btn" onClick={() => setState({ settingsOpen: 'audio' })}>
              {T.settings.audio} ›
            </button>
          </span>
        </Row>
      </Group>
      <Group title={T.settings.behaviour}>
        <Row label={T.settings.paused}>
          <Select
            value={tc.whenPaused}
            options={[
              { value: 'stop', label: T.settings.pausedStop },
              { value: 'freeze', label: T.settings.pausedFreeze },
            ]}
            onChange={(v) => setT({ whenPaused: v })}
          />
        </Row>
        <Row label={T.settings.offset} hint={T.settings.offsetHint}>
          <NumberInput value={tc.offsetFrames} min={-50} max={50} onChange={(v) => setT({ offsetFrames: Math.round(v) })} suffix={T.framesUnit} />
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- page web

function WebSection() {
  const w = useStore((s) => s.settings.web);
  const ifaces = useStore((s) => s.interfaces);
  const st = useStore((s) => s.web);
  const setW = (patch: Partial<S['web']>) => set((s) => ({ ...s, web: { ...s.web, ...patch } }));
  return (
    <>
      <Head title={T.settings.web} sub={T.settings.webSub} />
      <Group title={T.settings.server} aside={<Toggle on={w.enabled} onChange={(v) => setW({ enabled: v })} />}>
        <Row
          label={T.settings.netIface}
          hint={w.enabled ? <span class={st.state === 'ok' ? 'ok-text' : st.state === 'error' ? 'err-text' : ''}>{tr(st.message)}</span> : T.settings.webOff}
        >
          <Select<string>
            wide
            value={w.iface ?? ''}
            options={[{ value: '', label: tr(msg('net.all')) }, ...ifaces.map((i) => ({ value: i.name, label: `${i.address} (${i.name})` })), ...(w.iface && !ifaces.some((i) => i.name === w.iface) ? [{ value: w.iface, label: T.settings.missing(w.iface) }] : [])]}
            onChange={(v) => setW({ iface: v || null })}
          />
        </Row>
        <Row label="Port">
          <NumberInput value={w.port} min={1024} max={65535} onChange={(v) => setW({ port: Math.round(v) })} width={80} />
        </Row>
      </Group>
      {w.enabled && st.state === 'ok' && (
        <Group title={T.settings.addresses}>
          {st.urls.map((u) => (
            <Row label={<span class="mono web-url">{u}</span>}>
              <span class="web-actions">
                <button onClick={() => (api.copy(u), toast(T.settings.copied))}>{T.settings.copy}</button>
                <button onClick={() => api.openExternal(u)}>{T.settings.open}</button>
              </span>
            </Row>
          ))}
          <Row label={T.settings.openPages}>
            <span class="mono">
              <Dot state={st.clients ? 'ok' : 'off'} /> {st.clients}
            </span>
          </Row>
        </Group>
      )}
      <p class="set-note">{T.settings.webNote}</p>
    </>
  );
}

// ---------------------------------------------------------------- commandes (OSC, MIDI)

function ControlSection() {
  const c = useStore((s) => s.settings.control);
  const st = useStore((s) => s.control);
  const inputs = useStore((s) => s.midiInputs);
  const midiErr = useStore((s) => s.midiError);
  const learn = useStore((s) => s.midiLearn);
  const setC = <K extends keyof S['control']>(k: K, patch: Partial<S['control'][K]>) => set((s) => ({ ...s, control: { ...s.control, [k]: { ...s.control[k], ...patch } } }));
  const [host, setHost] = useState(c.oscOut.host);
  useEffect(() => setHost(c.oscOut.host), [c.oscOut.host]);
  const hostOk = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(host) || /^[a-z0-9.-]+$/i.test(host);
  useEffect(() => () => learnMidi(null), []);
  return (
    <>
      <Head title={T.settings.control} sub={T.settings.controlSub} />
      <Group title={T.settings.oscIn} aside={<Toggle on={c.oscIn.enabled} onChange={(v) => setC('oscIn', { enabled: v })} />}>
        <Row
          label={T.settings.udpPort}
          hint={c.oscIn.enabled ? <span class={st.state === 'ok' ? 'ok-text' : st.state === 'error' ? 'err-text' : ''}>{tr(st.message)}{st.last ? T.settings.lastOsc(st.last) : ''}</span> : T.settings.oscInOff}
        >
          <NumberInput value={c.oscIn.port} min={1024} max={65535} onChange={(v) => setC('oscIn', { port: Math.round(v) })} width={80} />
        </Row>
        <div class="osc-table">
          {CONTROL_ACTIONS.map((a) => (
            <div>
              <span class="mono">{a.osc}</span>
              <span>{T.actions[a.id]}</span>
            </div>
          ))}
          <div>
            <span class="mono">/lioro/track 3</span>
            <span>{T.settings.oscTrack}</span>
          </div>
          <div>
            <span class="mono">/lioro/seek 12.5</span>
            <span>{T.settings.oscSeek}</span>
          </div>
        </div>
      </Group>
      <Group title={T.settings.oscOut} aside={<Toggle on={c.oscOut.enabled} onChange={(v) => setC('oscOut', { enabled: v })} />}>
        <Row label={T.settings.destination} hint={T.settings.oscOutHint}>
          <input
            class={`ip-input mono ${hostOk ? '' : 'invalid'}`}
            value={host}
            spellcheck={false}
            onInput={(e) => setHost((e.target as HTMLInputElement).value.trim())}
            onBlur={() => hostOk && host && setC('oscOut', { host })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row label={T.settings.udpPort}>
          <NumberInput value={c.oscOut.port} min={1} max={65535} onChange={(v) => setC('oscOut', { port: Math.round(v) })} width={80} />
        </Row>
        <Row label={T.settings.messages} hint={T.settings.messagesHint}>
          <button onClick={() => setState({ settingsOpen: null, typesOpen: true })}>{T.timeline.types}</button>
        </Row>
      </Group>
      <Group title={T.settings.midiInput} aside={<Toggle on={c.midi.enabled} onChange={(v) => (setC('midi', { enabled: v }), v && setTimeout(() => void syncMidi()))} />}>
        <Row label={T.settings.device} hint={midiErr ? <span class="err-text">{tr(midiErr)}</span> : c.midi.enabled && !inputs.length ? T.settings.noMidiInput : undefined}>
          <Select<string>
            wide
            value={c.midi.device ?? ''}
            options={[{ value: '', label: T.settings.allInputs }, ...inputs.map((n) => ({ value: n, label: n })), ...(c.midi.device && !inputs.includes(c.midi.device) ? [{ value: c.midi.device, label: T.settings.missing(c.midi.device) }] : [])]}
            onChange={(v) => setC('midi', { device: v || null })}
          />
        </Row>
        {CONTROL_ACTIONS.map((a) => (
          <Row label={T.actions[a.id]}>
            <span class="midi-map">
              <span class={`mono ${c.midi.map[a.id] ? '' : 'muted'}`}>{learn === a.id ? T.settings.playNote : midiLabel(c.midi.map[a.id])}</span>
              <button class={learn === a.id ? 'primary' : ''} disabled={!c.midi.enabled} onClick={() => learnMidi(learn === a.id ? null : a.id)}>
                {learn === a.id ? T.cancel : T.settings.learn}
              </button>
              {c.midi.map[a.id] && (
                <button
                  class="mini"
                  title={T.remove}
                  onClick={() => set((s) => ({ ...s, control: { ...s.control, midi: { ...s.control.midi, map: Object.fromEntries(Object.entries(s.control.midi.map).filter(([k]) => k !== a.id)) } } }))}
                >
                  ×
                </button>
              )}
            </span>
          </Row>
        ))}
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- raccourcis

function ShortcutsSection() {
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+';
  const rows = T.shortcuts(mod);
  return (
    <>
      <Head title={T.settings.shortcuts} sub={T.settings.shortcutsSub} />
      <Group>
        {rows.map(([k, v]) => (
          <Row label={v}>
            <kbd>{k}</kbd>
          </Row>
        ))}
      </Group>
    </>
  );
}
