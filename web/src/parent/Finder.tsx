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
  const [otherWays, setOtherWays] = useState(false);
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

  const picture = (searching = false) => (
    <span class={`setup-illustration ${searching ? 'is-searching' : ''}`}>
      <Icon name={state.step === 'looking' && state.babies.length ? 'baby' : 'parent'} size={54} />
    </span>
  );

  if (state.step === 'asking' || state.step === 'confirm')
    return (
      <div class="finder" role="group" aria-label="Pairing">
        {picture()}
        <div aria-live="polite">
          <h1>{state.step === 'asking' ? 'Asking the baby phone…' : 'Now tap Allow on the baby phone'}</h1>
          {state.step === 'confirm' && <p>It should show this same number.</p>}
        </div>
        {state.step === 'confirm' && <strong class="match-number">{state.number}</strong>}
        <button class="text-button" onClick={() => finder.current?.cancel()}>Cancel</button>
      </div>
    );
  const babies = state.step === 'looking' ? state.babies : [];
  const offline = state.step === 'offline';
  return (
    <div class="finder">
      {state.step === 'looking' && state.problem && <p class="error" role="alert">{problems[state.problem]}</p>}
      {picture(active && !offline && !babies.length)}
      <div aria-live="polite">
        <h1>
          {offline ? 'Can’t search right now'
            : babies.length > 1 ? `${babies.length} baby phones found`
            : babies.length ? 'Baby phone found'
            : 'Looking for your baby phone'}
        </h1>
        <p>
          {offline ? 'The pairing service can’t be reached. Check the internet connection. Retrying…'
            : babies.length > 1 ? 'Connect to one, then check that the numbers match.'
            : babies.length ? 'It’s on your home network and ready to pair.'
            : 'Open Bambicam on it and tap Baby unit. Keep both phones on your home Wi-Fi.'}
        </p>
      </div>
      {babies.length === 1 && (
        <div class="found-babies">
          <button class="button" onClick={() => ask(babies[0])}>Connect</button>
        </div>
      )}
      {babies.length > 1 && (
        <div class="found-babies">
          {babies.map((id, index) => (
            <div class="found-baby" key={id}>
              <Icon name="baby" size={30} />
              <strong>Baby phone {index + 1}</strong>
              <button class="button" onClick={() => ask(id)}>Connect</button>
            </div>
          ))}
        </div>
      )}
      <details class="other-ways" open={otherWays} onToggle={(event) => setOtherWays(event.currentTarget.open)}>
        <summary>{babies.length ? 'Pair another way' : 'Not showing up?'}</summary>
        <form
          class="code-form"
          onSubmit={(event) => {
            event.preventDefault();
            ask(code);
            setCode('');
          }}
        >
          <label class="field">
            Enter the baby phone’s code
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
          <button class="button secondary" disabled={offline || code.length !== 4}>
            Connect with code
          </button>
        </form>
        {children}
      </details>
    </div>
  );
}
