// The home indicator's inset in the home-screen app. Without viewport-fit=cover iOS reports no
// safe-area insets, though the app's page runs under the home indicator: the root carries the inset
// then (`--safe-bottom`, styles.css), by the rule in logic/phone.ts.
import {homeIndicatorInset} from '../../logic/phone.ts';

export function startHomeIndicator(root: HTMLElement) {
  const standalone = (navigator as {standalone?: boolean}).standalone === true;
  const follow = () => {
    const inset = homeIndicatorInset(standalone, window.screen, {width: window.innerWidth, height: window.innerHeight});
    if (inset === null) root.style.removeProperty('--safe-bottom');
    else root.style.setProperty('--safe-bottom', `${inset}px`);
  };
  follow();
  window.addEventListener('resize', follow);
}
