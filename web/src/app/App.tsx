import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { PairingCode } from '../baby/PairingCode';
import { Finder } from '../parent/Finder';
import { Scanner } from '../parent/Scanner';
import { connectMonitor, type MonitorHandle, type Stage } from '../rtc/monitor';
import type { Path } from '../rtc/peer';
import { pathLabel } from '../ui/path';
import {
  delay,
  isTransient,
  startCapture,
  captureConstraints,
  captureModes,
  watchCapture,
  whenVisible,
  type CaptureState,
  type CaptureMode,
} from '../baby/capture';
import {
  defaultRelay,
  newSecret,
  needsServerApproval,
  pairingUrl,
  parsePairing,
  validateRelay,
} from '../signal/pairing';
import type { Role } from '../signal/crypto';
import { waitForParent, type PairRequest } from '../signal/lobby';
import { Brand, Icon } from '../ui/icons';
import { Video } from '../ui/Video';
import { ParentViewer } from '../parent/ParentViewer';
import { InstallApp } from './InstallApp';
import { ScreenAwake } from './ScreenAwake';
import { retireOfflineCache } from './retireOfflineCache';
import { DEFAULT_STUN, validateStun } from '../rtc/ice';
import { forgetRemembered, loadRemembered, saveRemembered, type RememberedPairing } from './remembered';
import { NightMode } from '../baby/NightMode';
import { AppMenu } from './AppMenu';
import { IconButton } from '../ui/IconButton';

const pageUrl = location.origin + location.pathname;
const initial = (() => {
  const value = location.href;
  if (!location.hash) return {};
  history.replaceState(null, '', location.pathname + location.search); // Keep secrets out of history and later copies.
  try {
    return { pairing: parsePairing(value, pageUrl) };
  } catch (error) {
    return { error: (error as Error).message };
  }
})();
const rememberedOnOpen = loadRemembered(pageUrl, 'parent');
const babyOnOpen = loadRemembered(pageUrl, 'baby');
// Opening the app resumes the last paired role; a scanned link always wins.
const resumeBaby = !initial.pairing && !initial.error && !!babyOnOpen
  && (babyOnOpen.last ?? 0) >= (rememberedOnOpen?.last ?? 0);
const initialPairing = initial.pairing ?? (initial.error || resumeBaby ? null : rememberedOnOpen);
const trustedServers = (resumeBaby ? babyOnOpen : rememberedOnOpen) ?? {
  relay: import.meta.env.VITE_RELAY_URL ?? defaultRelay(pageUrl),
  stun: import.meta.env.VITE_STUN_URL ?? '',
};
const initialPending = initial.pairing && needsServerApproval(initial.pairing, trustedServers)
  ? initial.pairing : null;
const labels: Record<Stage, string> = {
  connecting: 'Connecting to relay',
  waiting: 'Waiting for the other device',
  pairing: 'Connecting securely',
  live: 'Connected',
  reconnecting: 'Reconnecting',
  ended: 'Disconnected',
};

export function App() {
  const secure =
    window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && !!crypto.subtle;
  const [role, setRole] = useState<Role | null>(
    resumeBaby ? 'baby' : initialPairing || initial.error ? 'parent' : null,
  );
  const [relay, setRelay] = useState(
    initialPending ? trustedServers.relay : initialPairing?.relay ?? trustedServers.relay,
  );
  const [stun, setStun] = useState(
    initialPending ? trustedServers.stun : initialPairing?.stun ?? trustedServers.stun,
  );
  const [secret, setSecret] = useState(initialPairing?.secret ?? '');
  const [saved, setSaved] = useState(rememberedOnOpen);
  const [savedBaby, setSavedBaby] = useState(babyOnOpen);
  const [remember, setRemember] = useState(
    !!initialPairing && initialPairing.secret === rememberedOnOpen?.secret,
  );
  const [storageError, setStorageError] = useState('');
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [running, setRunning] = useState(!!initialPairing && !initialPending && secure);
  const [pendingPairing, setPendingPairing] = useState(initialPending);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<Stage>('connecting');
  const [path, setPath] = useState<Path | null>(null);
  const [capture, setCapture] = useState<CaptureState>('live');
  const [mode, setMode] = useState<CaptureMode>('video');
  const modeRef = useRef<CaptureMode>('video');
  const [remoteMode, setRemoteMode] = useState<CaptureMode>('video');
  const [signalingReady, setSignalingReady] = useState(false);
  const [error, setError] = useState(initial.error ?? '');
  const [scanning, setScanning] = useState(false);
  const [link, setLink] = useState('');
  const [generation, setGeneration] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [showCode, setShowCode] = useState(true);
  const [showQr, setShowQr] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [request, setRequest] = useState<PairRequest | null>(null);
  const [joinRejected, setJoinRejected] = useState(false);
  const captureRequest = useRef(0);
  const connectedOnce = useRef(false);
  const allowedOnce = useRef(false);
  const localRef = useRef<MediaStream | null>(null);
  const monitor = useRef<MonitorHandle | null>(null);
  const secretRef = useRef(secret);
  secretRef.current = secret;

  useEffect(() => {
    void retireOfflineCache();
    if (resumeBaby && secure) void startBaby(babyOnOpen);
  }, []);

  // The baby phone can be found only while its pairing panel is on screen.
  const discoverable = running && role === 'baby' && showCode;
  useEffect(() => {
    if (!discoverable) return;
    return waitForParent({
      relay, secret: () => secretRef.current, onCode: setCode, onRequest: setRequest,
    });
  }, [discoverable, relay]);
  useEffect(() => {
    if (discoverable) return;
    setCode(null);
    setRequest(null);
  }, [discoverable]);

  useEffect(() => {
    // A pairing link opened in an existing tab can be a fragment-only navigation.
    function openedPairing() {
      if (!location.hash) return;
      const value = location.href;
      history.replaceState(null, '', location.pathname + location.search);
      reset();
      setRole('parent');
      readCode(value);
    }
    window.addEventListener('hashchange', openedPairing);
    return () => window.removeEventListener('hashchange', openedPairing);
  }, [saved, local, relay, stun]);

  useEffect(() => {
    if (!local) return;
    const unwatch = watchCapture(local, {
      onState: setCapture,
      onEnded: () => void recoverCapture(local),
    });
    return unwatch;
  }, [local]);
  useEffect(() => () => {
    localRef.current?.getTracks().forEach((track) => track.stop());
  }, []);
  useEffect(() => {
    if (!running || !role || !secret) return;
    let active = true;
    connectedOnce.current = allowedOnce.current = false;
    setShowCode(true);
    setJoinRejected(false);
    setError('');
    setStage('connecting');
    setRemote(null);
    setPath(null);
    setSignalingReady(false);
    setRemoteMode('video');
    void connectMonitor({
      role,
      secret,
      relay,
      stun,
      stream: localRef.current ?? undefined,
      mode: modeRef.current,
      onSignaling: (ready) => { if (active) setSignalingReady(ready); },
      onMode: (value) => { if (active) setRemoteMode(value); },
      onStage: (value) => {
        if (active) {
          if (value === 'live') {
            connectedOnce.current = true;
            setShowCode(false);
          }
          setStage(value);
        }
      },
      onStream: (stream) => {
        if (active) setRemote(stream);
      },
      onPath: (value) => {
        if (active) setPath(value);
      },
      onError: (message) => {
        if (active) setError(message);
      },
      onJoinRejected: () => {
        if (active && role === 'baby') setJoinRejected(true);
      },
    })
      .then((handle) => {
        if (active) monitor.current = handle;
        else handle.close();
      })
      .catch(() => {
        if (active) {
          setError(
            'Could not start a secure connection. Use a current browser over HTTPS and try again.',
          );
          setStage('ended');
        }
      });
    // Only successful media connection stops expiry; an untrusted relay join does not.
    const expiry =
      role === 'baby' && savedBaby?.secret !== secret
        ? setTimeout(
            () => {
              if (active && !connectedOnce.current && !allowedOnce.current) setSecret(newSecret());
            },
            10 * 60 * 1000,
          )
        : undefined;
    return () => {
      active = false;
      monitor.current?.close();
      monitor.current = null;
      clearTimeout(expiry);
    };
  }, [running, role, secret, relay, stun, generation]);

  function reset() {
    captureRequest.current++;
    setRunning(false);
    setBusy(false);
    setRole(null);
    setSecret('');
    setError('');
    setScanning(false);
    localRef.current?.getTracks().forEach((track) => track.stop());
    localRef.current = null;
    setLocal(null);
    setRemote(null);
    setPath(null);
    setCapture('live');
    setLink('');
    setRemember(false);
    setStorageError('');
    setPendingPairing(null);
  }
  // Resuming uses the saved settings; the Start button uses what is on screen.
  async function startBaby(
    resume: RememberedPairing | null = savedBaby && { ...savedBaby, relay, stun, mode: modeRef.current },
  ) {
    const request = ++captureRequest.current;
    setError('');
    setBusy(true);
    try {
      if (resume?.mode) {
        modeRef.current = resume.mode;
        setMode(resume.mode);
      }
      setRelay(validateRelay(resume?.relay ?? relay, pageUrl));
      setStun(validateStun(resume?.stun ?? stun));
      const stream = await startCapture(undefined, modeRef.current);
      if (request !== captureRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      localRef.current = stream;
      setLocal(stream);
      setCapture('live');
      setSecret(resume?.secret ?? newSecret());
      if (resume) persistBaby(resume);
      setRunning(true);
    } catch (err) {
      if (request !== captureRequest.current) return;
      setError(
        err instanceof DOMException
          ? modeRef.current === 'audio'
            ? 'Microphone unavailable. Allow microphone access and close any other app using it, then try again.'
            : 'Camera or microphone unavailable. Allow both permissions and close any other app using the camera, then try again.'
          : (err as Error).message,
      );
    } finally {
      if (request === captureRequest.current) setBusy(false);
    }
  }
  async function changeMode(nextMode: CaptureMode) {
    if (busy || capture !== 'live' || nextMode === modeRef.current) return;
    if (!running || !localRef.current) {
      modeRef.current = nextMode;
      setMode(nextMode);
      return;
    }
    const request = ++captureRequest.current;
    const old = localRef.current;
    let camera: MediaStream | undefined;
    setBusy(true);
    setError('');
    try {
      let stream: MediaStream;
      if (nextMode === 'audio') stream = new MediaStream(old.getAudioTracks());
      else {
        const constraints = captureConstraints(old, nextMode).video as MediaTrackConstraints;
        const track = old.getVideoTracks()[0];
        if (track) {
          await track.applyConstraints(constraints);
          stream = old;
        } else {
          camera = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
          stream = new MediaStream([...old.getAudioTracks(), ...camera.getVideoTracks()]);
        }
      }
      if (request !== captureRequest.current) {
        camera?.getTracks().forEach((track) => track.stop());
        return;
      }
      await monitor.current?.replaceStream(stream, nextMode);
      if (request !== captureRequest.current) {
        camera?.getTracks().forEach((track) => track.stop());
        return;
      }
      // Keep the microphone alive through manual video changes. A disabled or
      // hidden video element alone would still leave the camera transmitting.
      modeRef.current = nextMode;
      setMode(nextMode);
      if (savedBaby) persistBaby({ ...savedBaby, mode: nextMode });
      localRef.current = stream;
      setLocal(stream);
      if (nextMode === 'audio') old.getVideoTracks().forEach((track) => track.stop());
    } catch {
      camera?.getTracks().forEach((track) => track.stop());
      if (request === captureRequest.current)
        setError('Could not change monitoring mode. Check camera access and try again.');
    } finally {
      if (request === captureRequest.current) setBusy(false);
    }
  }
  // A phone call or the system can end capture while monitoring. Reacquire the
  // same devices once the app is in front again and swap the tracks in place,
  // so the parent keeps its connection without scanning again.
  async function recoverCapture(old: MediaStream) {
    const request = ++captureRequest.current;
    old.getTracks().forEach((track) => track.stop());
    setBusy(false);
    setCapture('recovering');
    setError('');
    for (let attempt = 0; ; attempt++) {
      await whenVisible();
      if (request !== captureRequest.current) return;
      try {
        const stream = await startCapture(old, modeRef.current);
        if (request !== captureRequest.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        localRef.current = stream;
        setLocal(stream);
        setCapture('live');
        void monitor.current?.replaceStream(stream, modeRef.current).catch(() => {
          if (request === captureRequest.current) setGeneration((value) => value + 1);
        });
        return;
      } catch (err) {
        if (request !== captureRequest.current) return;
        if (attempt >= 3 || !isTransient(err)) break;
        await delay(1_000 * 2 ** attempt);
      }
    }
    if (request !== captureRequest.current) return;
    setCapture('live');
    setRunning(false);
    localRef.current = null;
    setLocal(null);
    setError(
      modeRef.current === 'audio'
        ? 'The microphone stopped and could not be restarted. Check microphone access and start capture again.'
        : 'The camera or microphone stopped and could not be restarted. Check this device, close other apps using the camera, and start capture again.',
    );
  }
  function readCode(value: string) {
    setScanning(false);
    setError('');
    try {
      const pairing = parsePairing(value.trim(), pageUrl);
      setLink('');
      setRole('parent');
      if (needsServerApproval(pairing, { relay, stun })) {
        setRunning(false);
        setPendingPairing(pairing);
      } else acceptPairing(pairing);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function acceptPairing(pairing: NonNullable<typeof initial.pairing>) {
    setPendingPairing(null);
    setSecret(pairing.secret);
    setRelay(pairing.relay);
    setStun(pairing.stun);
    setRemember(pairing.secret === saved?.secret);
    setRunning(secure);
    // Reopening the same code must also rebuild the session reset by hashchange.
    setGeneration((value) => value + 1);
  }
  function startParent() {
    try {
      const relayUrl = validateRelay(relay, pageUrl);
      const stunUrl = validateStun(stun);
      setRelay(relayUrl);
      setStun(stunUrl);
      if (remember) persistPairing(relayUrl, stunUrl);
      setRunning(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function persistPairing(relayUrl = relay, stunUrl = stun) {
    try {
      setSaved(saveRemembered('parent', { secret, relay: relayUrl, stun: stunUrl }));
      setRemember(true);
      setStorageError('');
    } catch {
      setRemember(false);
      setStorageError(
        'This browser could not save the pairing. You can still connect; keep the pairing link for next time.',
      );
    }
  }
  function forget() {
    try {
      forgetRemembered('parent');
      setSaved(null);
      reset();
      return true;
    } catch {
      setStorageError(
        'This browser could not remove the saved pairing. Clear this site’s data in browser settings.',
      );
    }
  }
  function persistBaby(pairing: RememberedPairing) {
    try {
      setSavedBaby(saveRemembered('baby', pairing));
    } catch {
      setStorageError('This browser could not save the pairing. Pair again after closing this page.');
    }
  }
  function allowParent(asking: PairRequest) {
    allowedOnce.current = true; // The parent now holds this secret, so keep it.
    persistBaby({ secret, relay, stun, mode });
    asking.allow();
    setRequest(null);
  }
  function pairedAtHome(received: string) {
    setError('');
    setSecret(received);
    setStun('');
    try {
      setSaved(saveRemembered('parent', { secret: received, relay, stun: '' }));
      setRemember(true);
    } catch {
      setStorageError('This browser could not save the pairing. Pair again after closing this page.');
    }
    setRunning(true);
  }
  function useSaved() {
    if (!saved) return;
    try {
      setSaved(saveRemembered('parent', saved));
    } catch { /* The pairing already in memory still works. */ }
    setRunning(secure);
    setRole('parent');
    setSecret(saved.secret);
    setRelay(saved.relay);
    setStun(saved.stun);
    setRemember(true);
    setError('');
  }
  function retry() {
    setError('');
    setRemote(null);
    setGeneration((value) => value + 1);
    if (role !== 'baby') return;
    try {
      forgetRemembered('baby');
      setSavedBaby(null);
    } catch {
      setStorageError('This browser could not remove the saved pairing. Clear this site’s data in browser settings.');
    }
    setSecret(newSecret());
  }

  const watching = running && role === 'parent';
  const paired = stage === 'live';
  // Both phones usually sit in a dark room while monitoring.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('is-dark', running);
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const before = metas.map((meta) => meta.content);
    if (running) metas.forEach((meta) => (meta.content = '#15121c'));
    return () => metas.forEach((meta, index) => (meta.content = before[index]));
  }, [running]);
  // Keyed so each screen change replays the entry motion.
  const screen = !role ? 'welcome'
    : role === 'baby' ? (running ? 'baby-live' : 'baby-setup')
    : pendingPairing ? 'servers' : running ? 'watching' : secret ? 'connect' : 'find';
  const mediaSettings = (
    <label class="field">
      Monitoring mode
      <select value={mode} disabled={busy || capture !== 'live'}
        onChange={(event) => void changeMode(event.currentTarget.value as CaptureMode)}>
        {Object.entries(captureModes).map(([value, label]) => <option value={value}>{label}</option>)}
      </select>
      <small>{mode === 'audio' ? 'Microphone on, camera off.' : mode === 'reduced'
        ? 'Smaller picture, up to 10 frames per second. Sound stays on.'
        : 'Full video with continuous sound.'}</small>
    </label>
  );
  const settings = (
    <details class="menu-section">
      <summary>
        <Icon name="settings" size={20} /> Advanced
      </summary>
      <div class="menu-content">
        {path && pathLabel[path] && <p class="path-note">{pathLabel[path]}</p>}
        <p class="connection-origin">App loaded from: {location.origin}</p>
        <p>Local media does not mean the app and connection service are hosted locally.</p>
        <fieldset disabled={running || busy || scanning}>
          <label class="field">
            Connection preference
            <select value={stun ? 'across' : 'local'} onChange={(event) =>
              setStun(event.currentTarget.value === 'local' ? '' : trustedServers.stun || DEFAULT_STUN)}>
              <option value="local">Same network (recommended)</option>
              <option value="across">Across networks</option>
            </select>
          </label>
          <p>
            Same network turns off external discovery. To work without internet, host both
            this app and its connection service on your home network.
          </p>
          <label class="field">
            Relay address
            <input
              type="url"
              value={relay}
              onInput={(event) => setRelay(event.currentTarget.value)}
              spellcheck={false}
              autoComplete="off"
            />
          </label>
          <p>Connects your devices using encrypted messages. Video and sound travel directly.</p>
          <label class="field">
            STUN server (optional)
            <input
              type="text"
              value={stun}
              onInput={(event) => setStun(event.currentTarget.value)}
              spellcheck={false}
              autoComplete="off"
              placeholder="Blank for the same Wi-Fi only"
            />
          </label>
          <p>
            Helps across networks. Its operator sees your IP, never media. Leave blank for LAN only.
          </p>
        </fieldset>
        {running && <p>Stop monitoring to change these settings.</p>}
      </div>
    </details>
  );

  return (
    <div class={`shell ${watching ? 'is-watching' : ''} ${running ? 'is-monitoring' : ''}`}>
      <header class="app-header">
        <Brand />
        <div class="header-actions">
          {role && (
            <IconButton
              icon={running ? 'close' : 'back'}
              label={running ? 'Stop & go back' : 'Choose a different role'}
              onClick={reset}
            />
          )}
          <AppMenu onOpenChange={setOptionsOpen}>
            {(close) => (
              <>
                {role === 'baby' && running && (
                  <button
                    class="menu-row"
                    onClick={() => {
                      setShowCode((value) => !value);
                      close();
                    }}
                  >
                    <Icon name="scan" size={20} /> {showCode ? 'Hide pairing code' : 'Show pairing code'}
                  </button>
                )}
                {role === 'baby' && running && (
                  <button
                    class="menu-row"
                    onClick={() => {
                      retry();
                      close();
                    }}
                  >
                    <Icon name="scan" size={20} /> New pairing code
                  </button>
                )}
                {role === 'baby' && running && <div class="menu-content">{mediaSettings}</div>}
                {role === 'parent' && running && saved?.secret !== secret && (
                  <button
                    class="menu-row"
                    onClick={() => {
                      persistPairing();
                      close();
                    }}
                  >
                    <Icon name="bookmark" size={20} /> Remember this baby unit
                  </button>
                )}
                {saved && role !== 'baby' && (
                  <button
                    class="menu-row"
                    onClick={() => {
                      forget();
                      close();
                    }}
                  >
                    <Icon name="forget" size={20} /> Forget baby unit
                  </button>
                )}
                <InstallApp />
                <details class="menu-section">
                  <summary>
                    <Icon name="help" size={20} /> Using bambicam
                  </summary>
                  <div class="menu-content">
                    <p>
                      Keep the baby phone open and unlocked. Use Dim screen to darken its display;
                      tap to show the controls again.
                    </p>
                    <p>
                      On the parent, turn your phone for landscape. Turn off Portrait Orientation
                      Lock on iPhone if needed.
                    </p>
                    <p>
                      PiP depends on your browser. Try Safari if it is unavailable in the Home
                      Screen app. Locking the phone can interrupt playback.
                    </p>
                    <p>
                      Same Wi-Fi is most reliable. Some mobile and guest networks block direct
                      connections.
                    </p>
                    <p>
                      Allowing a phone saves the pairing on both devices, so opening Bambicam
                      reconnects them. If a phone is lost, use New pairing code on the baby phone.
                      It disconnects every phone you allowed before.
                    </p>
                  </div>
                </details>
                {settings}
              </>
            )}
          </AppMenu>
        </div>
      </header>
      <main>
        {running && (
          <span class="sr-only" role="status">
            {labels[stage]}
          </span>
        )}
        {storageError && (
          <p class="error" role="alert">
            {storageError}
          </p>
        )}
        {!secure && (
          <p class="error" role="alert">
            Open the trusted HTTPS address on both phones to use the camera.
          </p>
        )}
        {error && !watching && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        {paired && !signalingReady && !watching && (
          <p class="notice">Monitoring continues. Connection setup is unavailable; retrying in the background.</p>
        )}
        <div class="screen" key={screen}>
          {!role ? (
            <div class="welcome">
              <div class="intro">
                <h1>A little closer.<br />Even from the next room.</h1>
                <p>Choose what this device will do.</p>
              </div>
              <div class="role-picker">
                <button
                  class="role-choice baby-choice"
                  onClick={() => {
                    setRole('baby');
                    setError('');
                    if (savedBaby && secure) void startBaby(savedBaby);
                  }}
                >
                  <span class="role-icon">
                    <Icon name="baby" size={34} />
                  </span>
                  <span class="role-copy">
                    <strong>Baby unit</strong>
                    <span>{savedBaby ? 'Start the camera' : 'Set up the camera'}</span>
                  </span>
                  <Icon name="arrow-up-right" size={20} />
                </button>
                <button
                  class="role-choice parent-choice"
                  onClick={() => {
                    if (saved) useSaved();
                    else {
                      setRole('parent');
                      setError('');
                    }
                  }}
                >
                  <span class="role-icon">
                    <Icon name="parent" size={34} />
                  </span>
                  <span class="role-copy">
                    <strong>Parent unit</strong>
                    <span>{saved ? 'Watch baby' : 'Connect to baby'}</span>
                  </span>
                  <Icon name="arrow-up-right" size={20} />
                </button>
              </div>
              <p class="privacy-note">
                <a
                  href="https://github.com/dylantientcheu/bambicam/blob/main/docs/PRIVACY.md"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="lock" size={15} /> Privacy first.
                </a>
                <a
                  href="https://github.com/dylantientcheu/bambicam"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open source on GitHub <Icon name="arrow-up-right" size={15} />
                </a>
              </p>
            </div>
          ) : role === 'baby' ? (
            running ? (
              <>
                {joinRejected && (
                  <div class="notice" role="alert">
                    <p>
                      The relay reported another device trying to join. If this wasn’t you,
                      create a new pairing code and scan it with your parent phone.
                    </p>
                    <button class="text-button" onClick={retry}>New pairing code</button>
                    <button class="text-button" onClick={() => setJoinRejected(false)}>Dismiss</button>
                  </div>
                )}
                {capture !== 'live' && (
                  <p class="notice" data-capture={capture}>
                    {capture === 'paused'
                      ? mode === 'audio'
                        ? 'Microphone paused by the system. Bring this app to the front.'
                        : 'Camera paused by the system. Bring this app to the front.'
                      : mode === 'audio' ? 'Restarting microphone…' : 'Restarting camera and microphone…'}
                  </p>
                )}
                <div class={`monitor-layout ${!showCode ? 'is-paired' : ''}`}>
                  <div class="baby-picture">
                    <Video stream={local} local audioOnly={mode === 'audio'} />
                  </div>
                  {!showCode && (
                    <section class="baby-status" aria-label="Monitoring">
                      <h1>
                        <span class="status-dot" data-tone={paired ? undefined : 'warn'} />
                        {paired ? 'Parent connected' : 'Parent disconnected'}
                      </h1>
                      <p>{!paired
                        ? 'Trying to reconnect. Keep this phone open.'
                        : mode === 'audio' ? 'They can hear this room. Keep this phone plugged in and open.'
                        : 'They can see and hear this room. Keep this phone plugged in and open.'}</p>
                      <NightMode connected={paired && capture === 'live' && !optionsOpen && !joinRejected} />
                    </section>
                  )}
                  {showCode && (
                    <aside class="pairing-panel">
                      {request ? (
                        <div role="alertdialog" aria-labelledby="request-title" aria-describedby="request-help">
                          <h1 id="request-title">Let this phone watch?</h1>
                          <strong class="match-number">{request.number}</strong>
                          <p id="request-help">Only allow it if your other phone shows this number.</p>
                          <button class="button" onClick={() => allowParent(request)}>Allow</button>
                          <button class="text-button" onClick={request.deny}>Don’t allow</button>
                        </div>
                      ) : (
                        <>
                          <h1>{savedBaby ? 'Waiting for your phone.' : 'Pair your phone.'}</h1>
                          <p>{savedBaby
                            ? 'Open Bambicam on your paired phone and it connects by itself.'
                            : 'On your other phone, open Bambicam and tap Parent unit.'}</p>
                          <p class="short-code">
                            {code ? <>Code <strong>{code}</strong></> : 'Getting a code…'}
                          </p>
                          <details class="paste-link" open={showQr}
                            onToggle={(event) => setShowQr(event.currentTarget.open)}>
                            <summary>Use a QR code instead</summary>
                            <PairingCode url={pairingUrl(secret, relay, pageUrl, stun)} />
                            <p>Anyone with this QR code can connect. Only share it with your parent device.</p>
                          </details>
                        </>
                      )}
                    </aside>
                  )}
                </div>
                <ScreenAwake active={stage !== 'ended'} />
              </>
            ) : (
              <div class="setup-panel">
                <span class="setup-illustration">
                  <Icon name="baby" size={58} />
                </span>
                <h1>Baby camera</h1>
                <p>Leave this phone with your little one.</p>
                {mediaSettings}
                <button class="button" disabled={!secure || busy} onClick={() => void startBaby()}>
                  {mode === 'audio' ? (busy ? 'Allow microphone…' : 'Start microphone')
                    : (busy ? 'Allow camera & microphone…' : 'Start camera & microphone')}
                </button>
              </div>
            )
          ) : pendingPairing ? (
            <div class="setup-panel">
              <h1>This code uses different servers.</h1>
              <p>
                Their operators can see your IP address and connection timing. Continue only if
                these match the settings on your baby phone.
              </p>
              <p>Relay: {pendingPairing.relay}</p>
              <p>STUN: {pendingPairing.stun || 'Off'}</p>
              <button class="button" disabled={!secure} onClick={() => acceptPairing(pendingPairing)}>
                Use these servers
              </button>
              <button class="text-button" onClick={reset}>Cancel</button>
            </div>
          ) : running ? (
            <>
              <ParentViewer
                stream={stage === 'ended' ? null : remote}
                status={labels[stage]}
                live={paired}
                notice={error}
                mode={remoteMode}
                signalingReady={signalingReady}
              />
              <ScreenAwake active={stage !== 'ended'} />
              {stage === 'waiting' && error && saved?.secret === secret && (
                <button class="button secondary retry-button" onClick={() => {
                  if (forget()) setRole('parent');
                }}>
                  Pair again
                </button>
              )}
              {stage === 'ended' && (
                <button class="button secondary retry-button" onClick={retry}>
                  Try connecting again
                </button>
              )}
            </>
          ) : (
            <div class="setup-panel parent-setup">
              {secret ? (
                <>
                  <span class="setup-illustration">
                    <Icon name="parent" size={58} />
                  </span>
                  <h1>Baby camera</h1>
                  {saved?.secret !== secret && (
                    <label class="remember-choice">
                      <input
                        type="checkbox"
                        checked={remember}
                        onChange={(event) => setRemember(event.currentTarget.checked)}
                      />{' '}
                      Remember this baby unit
                    </label>
                  )}
                  <button class="button" disabled={!secure} onClick={startParent}>
                    Connect to baby
                  </button>
                  <button class="text-button" onClick={() => setSecret('')}>
                    Use a different code
                  </button>
                </>
              ) : (
                <>
                  {scanning ? (
                    <Scanner onScan={readCode} onCancel={() => setScanning(false)} />
                  ) : (
                    <Finder relay={relay} active={secure && !optionsOpen} onPaired={pairedAtHome}>
                      <button class="text-button" disabled={!secure} onClick={() => setScanning(true)}>
                        Scan a QR code
                      </button>
                      <details class="paste-link">
                        <summary>Have a pairing link?</summary>
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            readCode(link);
                          }}
                        >
                          <label class="field">
                            Pairing link
                            <input
                              type="text"
                              value={link}
                              onInput={(event) => setLink(event.currentTarget.value)}
                              autoComplete="off"
                              spellcheck={false}
                              placeholder="Paste the link"
                            />
                          </label>
                          <button class="button secondary" disabled={!link.trim()}>
                            Use pairing link
                          </button>
                        </form>
                      </details>
                    </Finder>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
