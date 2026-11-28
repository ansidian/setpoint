import './styles.css';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {forgetShape} from './app/forgetShape.ts';
import {Root} from './app/Root.tsx';
// After every component's own styles, so the phone's layout wins below 640 px.
import './phone.css';
import {startGlow} from './app/glow.ts';
import {startTheme} from './app/theme.ts';
import {applyTokens} from './tokens.ts';

applyTokens(document.documentElement);
startTheme(document.documentElement);
startGlow(document.documentElement);
forgetShape();
// iOS Safari draws `:active` (every tap's press, phone.css) only under a touch listener.
document.addEventListener('touchstart', () => {}, {passive: true});
createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
