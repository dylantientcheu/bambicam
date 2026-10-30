import { render } from 'preact';
import { App } from './app/App';
import './style.css';

// iOS Safari only applies :active to touched elements when a touch listener exists.
document.addEventListener('touchstart', () => {}, { passive: true });

render(<App />, document.getElementById('app')!);
