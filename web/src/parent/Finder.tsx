import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { findBaby, type FindState } from '../signal/lobby';
import { Icon } from '../ui/icons';

const problems = {
  gone: 'No baby phone is waiting with that code. Check the number on its screen.',
  busy: 'That baby phone is answering another phone. Try again in a moment.',
  'slow-down': 'Too many tries. Wait a minute, then try again.',
  ended: 'The baby phone did not allow this. Tap Connect to ask again.',
};

/** Finds baby phones behind the same home connection and asks one to pair. */
export function Finder({ relay, active, onPaired, children }: {
  relay: string;
  active: boolean;
  onPaired: (secret: string) => void;
  /** Other ways to pair, hidden while a baby phone is being asked. */
  children: ComponentChildren;
}) {
  const [state, setState] = useState<FindState>({ step: 'looking', babies: [] });
  const [code, setCode] = useState('');
  const finder = useRef<ReturnType<typeof findBaby> | null>(null);
  const paired = useRef(onPaired);
  paired.current = onPaired;
  useEffect(() => {
    if (!active) return;
    const current = findBaby({ relay, onState: setState, onPaired: (secret) => paired.current(secret) });
    finder.current = current;
    return () => {
      current.close();
      setState({ step: 'looking', babies: [] });
    };
  }, [relay, active]);
  const ask = (target: string) => finder.current?.ask(target);

  if (state.step === 'asking' || state.step === 'confirm')
    return (
      <div class="finder" role="group" aria-label="Pairing">
        {state.step === 'asking' ? <p aria-live="polite">Asking the baby phone…</p> : (
          <>
            <p aria-live="polite">On the baby phone, check for this number and tap <strong>Allow</strong>.</p>
            <strong class="match-number">{state.number}</strong>
          </>
        )}
        <button class="text-button" onClick={() => finder.current?.cancel()}>Cancel</button>
      </div>
    );
  const babies = state.step === 'looking' ? state.babies : [];
  return (
    <div class="finder">
      {state.step === 'looking' && state.problem && <p class="error" role="alert">{problems[state.problem]}</p>}
      {babies.map((id, index) => (
        <div class="found-baby" key={id}>
          <Icon name="baby" size={30} />
          <strong>Baby phone found{babies.length > 1 ? ` (${index + 1})` : ''}</strong>
          <button class="button" onClick={() => ask(id)}>Connect</button>
        </div>
      ))}
      {!babies.length && (
        <p class="finder-status" aria-live="polite">
          {state.step === 'offline'
            ? 'Cannot reach the pairing service. Check the internet connection. Retrying…'
            : 'Looking for a baby phone on your home network…'}
        </p>
      )}
      <form
        class="code-form"
        onSubmit={(event) => {
          event.preventDefault();
          ask(code);
          setCode('');
        }}
      >
        <label class="field">
          Not showing up? Enter the baby phone’s code
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]{4}"
            maxLength={4}
            autoComplete="off"
            placeholder="4 digits"
            value={code}
            onInput={(event) => setCode(event.currentTarget.value.replace(/\D/g, ''))}
          />
        </label>
        <button class="button secondary" disabled={state.step === 'offline' || code.length !== 4}>
          Connect with code
        </button>
      </form>
      {children}
    </div>
  );
}
