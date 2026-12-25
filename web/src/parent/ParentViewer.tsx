import { useEffect, useRef, useState } from 'preact/hooks';
import { useFrameWatch } from '../ui/useFrameWatch';
import { Video } from '../ui/Video';
import { IconButton } from '../ui/IconButton';
import { useVideoPresentation } from '../ui/useVideoPresentation';
import { AudioLevel } from './AudioLevel';
import './viewer.css';
import type { CaptureMode } from '../baby/capture';

/** Seconds since a working connection dropped, or null while live or never connected. */
function useLostSeconds(live: boolean) {
  const [seconds, setSeconds] = useState<number | null>(null);
  const wasLive = useRef(false);
  useEffect(() => {
    if (live) {
      wasLive.current = true;
      setSeconds(null);
      return;
    }
    if (!wasLive.current) return;
    const start = Date.now();
    const tick = () => setSeconds(Math.floor((Date.now() - start) / 1000));
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [live]);
  return seconds;
}
const lostFor = (seconds: number) => seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)} min`;

export function ParentViewer({
  stream,
  status,
  live,
  notice,
  mode,
  signalingReady,
}: {
  stream: MediaStream | null;
  status: string;
  live: boolean;
  notice: string;
  mode: CaptureMode;
  signalingReady: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [controls, setControls] = useState(true);
  const view = useVideoPresentation(video, frame, stream);
  const staleSeconds = useFrameWatch(video, stream, mode !== 'audio');
  const stale = staleSeconds > 0;
  const lostSeconds = useLostSeconds(live);
  const lost = lostSeconds !== null;
  const state = !live
    ? { tone: 'warn', text: 'Connection lost' }
    : stale ? { tone: 'warn', text: 'Picture frozen' }
    : { tone: undefined, text: mode === 'audio' ? 'Live · sound only' : 'Live' };
  useEffect(() => {
    if (mode === 'audio' && view.pip) void view.togglePip();
  }, [mode, view.pip]);

  function reveal() {
    setControls(true);
    clearTimeout(timer.current);
    if (!stream || !live || view.pip) return;
    timer.current = setTimeout(() => {
      // Keyboard users must keep their focused control in view.
      if (!frame.current?.querySelector(':focus-visible')) setControls(false);
    }, 3_500);
  }
  useEffect(() => {
    reveal();
    return () => clearTimeout(timer.current);
  }, [stream, live, view.expanded, view.fullscreen, view.pip]);

  return (
    <div
      ref={frame}
      class={`parent-viewer ${lost || stale ? 'has-problem' : ''} ${view.expanded ? 'is-expanded' : ''} ${controls ? 'controls-visible' : ''}`}
      aria-label="Parent video player"
      onPointerDown={reveal}
      onFocusCapture={reveal}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse') reveal();
      }}
    >
      <div class="viewer-picture">
        <Video
          videoRef={video}
          stream={stream}
          status={status === 'Connected' ? undefined : status}
          audioOnly={mode === 'audio'}
        />
        {view.pip && (
          <div class="pip-placeholder">
            <p>Playing in Picture in Picture</p>
            <button class="viewer-return" onClick={view.togglePip}>
              Bring video back
            </button>
          </div>
        )}
      </div>
      {/* The page already announces the connection state to screen readers. */}
      {(live || lost) && (
        <div class="viewer-status" aria-hidden="true">
          <span class="status-dot" data-tone={state.tone} /> {state.text}
        </div>
      )}
      {(stale || lost || (!live && stream) || notice || view.error || (live && !signalingReady)) && (
        <div class="viewer-notice" role={stale || !live || notice || view.error ? 'alert' : undefined} data-stale={stale && !lost ? 'true' : undefined}>
          <p>
            {stale && !lost
              ? 'Video may be frozen.'
              : view.error && !lost
                ? 'This view isn’t available.'
                : live && !notice
                  ? 'Monitoring continues. Connection setup is unavailable; retrying in the background.'
                  : lost
                    ? `You can’t see or hear your baby.${status === 'Disconnected' ? '' : ' Reconnecting…'}`
                    : 'Connection interrupted. Retrying…'}
          </p>
          {lost && <small aria-hidden="true">Lost {lostFor(lostSeconds)} ago</small>}
          {stale && !lost ? (
            <small>No new picture for {staleSeconds}s. Check the baby phone.</small>
          ) : (
            (notice || view.error) && (
              <details>
                <summary>Details</summary>
                <p>{view.error || notice}</p>
              </details>
            )
          )}
        </div>
      )}
      <div class="viewer-meter">
        <AudioLevel stream={stream} />
      </div>
      <div class="viewer-toolbar" aria-label="Viewing controls">
        {((mode !== 'audio' && view.pipAvailable) || view.pip) && (
          <IconButton
            icon="pip"
            pressed={view.pip}
            label={view.pip ? 'Exit Picture in Picture' : 'Picture in Picture'}
            onClick={view.togglePip}
          />
        )}
        <IconButton
          expand
          icon={view.fullscreen || view.expanded ? 'collapse' : 'expand'}
          pressed={view.fullscreen || view.expanded}
          label={
            view.fullscreen || view.expanded
              ? 'Exit full view'
              : view.nativeFullscreen
                ? 'Full screen'
                : 'Expand view'
          }
          onClick={view.toggleFullscreen}
        />
      </div>
    </div>
  );
}
