import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { IconButton } from '../ui/IconButton';

const sheetLayout = '(max-width: 760px)';

export function AppMenu({
  children,
  onOpenChange,
}: {
  children: (close: () => void) => ComponentChildren;
  onOpenChange: (open: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ id: number; y: number; dy: number; t: number; speed: number } | null>(null);

  const close = () => {
    const sheet = dialog.current;
    if (!sheet?.open || sheet.classList.contains('is-closing')) return;
    sheet.classList.add('is-closing');
    void Promise.allSettled(sheet.getAnimations().map((animation) => animation.finished)).then(() => {
      sheet.close();
      sheet.classList.remove('is-closing');
      sheet.style.removeProperty('--drag');
    });
  };

  const startDrag = (event: PointerEvent) => {
    const target = event.target as Element;
    if (!matchMedia(sheetLayout).matches || target.closest('button')) return;
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, y: event.clientY, dy: 0, t: event.timeStamp, speed: 0 };
    dialog.current?.classList.add('is-dragging');
  };
  const moveDrag = (event: PointerEvent) => {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    const dy = Math.max(0, event.clientY - state.y);
    const elapsed = event.timeStamp - state.t;
    if (elapsed > 0) state.speed = (dy - state.dy) / elapsed;
    state.dy = dy;
    state.t = event.timeStamp;
    dialog.current?.style.setProperty('--drag', `${dy}px`);
  };
  const endDrag = (event: PointerEvent) => {
    const state = drag.current;
    const sheet = dialog.current;
    if (!state || state.id !== event.pointerId || !sheet) return;
    drag.current = null;
    sheet.classList.remove('is-dragging');
    // Dismiss on a far pull or a quick flick; otherwise spring back.
    const dismiss = event.type === 'pointerup'
      && (state.dy > sheet.offsetHeight * 0.3 || (state.speed > 0.45 && state.dy > 12));
    if (dismiss) close();
    else sheet.style.removeProperty('--drag');
  };

  return (
    <>
      <IconButton
        icon="more"
        label="Options"
        onClick={() => {
          dialog.current?.showModal();
          onOpenChange(true);
        }}
      />
      <dialog
        ref={dialog}
        class="options-sheet"
        aria-labelledby="options-title"
        onClose={() => onOpenChange(false)}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target === dialog.current) close();
        }}
      >
        <div class="sheet-content">
          <div
            class="sheet-grab"
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <span class="sheet-handle" aria-hidden="true" />
            <div class="sheet-heading">
              <h2 id="options-title">Options</h2>
              <IconButton icon="close" label="Close options" onClick={close} />
            </div>
          </div>
          {children(close)}
        </div>
      </dialog>
    </>
  );
}
