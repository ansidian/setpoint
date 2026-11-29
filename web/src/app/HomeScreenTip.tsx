// The Add to Home Screen tip: on the phone in a Safari tab, signed in, a toast-like pill at the top
// of the screen says Setpoint can be added to the Home Screen. iOS has no install prompt, so a page
// can't add itself. Tapping the pill opens it to the steps (Share, then Add to Home Screen). Its × (or
// Got it on the steps) hides it for good on this device. It waits rather than running out of time,
// clear of the app's toast at the bottom. The installed app never shows it: `navigator.standalone` is
// true there, and its storage starts empty anyway.
import {useState} from 'react';
import {Icon} from '../ui/Icon.tsx';
import {inSafariTab, usePhone} from './Phone.tsx';

const KEY = 'setpoint.homeScreenTip';

const dismissed = () => {
  try {
    return localStorage.getItem(KEY) === 'dismissed';
  } catch {
    return false;
  }
};

export function HomeScreenTip() {
  const phone = usePhone();
  const [gone, setGone] = useState(dismissed);
  const [open, setOpen] = useState(false);
  if (!phone || gone || !inSafariTab()) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(KEY, 'dismissed');
    } catch {
      // Private browsing: hidden until the page loads again.
    }
    setGone(true);
  };

  if (open) {
    return (
      <div className="toast ph home-tip open" role="status">
        <span className="tone"><Icon name="smartphone" size={16} /></span>
        <span className="txt">In Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Setpoint then opens as an app.</span>
        <button className="btn ghost sm" type="button" onClick={dismiss}>Got it</button>
      </div>
    );
  }
  return (
    <div className="toast ph home-tip" role="status">
      <button className="home-tip-open" type="button" onClick={() => setOpen(true)}>
        <span className="tone"><Icon name="smartphone" size={16} /></span>
        <span className="txt">Add Setpoint to your Home Screen</span>
      </button>
      <button className="ibtn sm" type="button" aria-label="Dismiss" onClick={dismiss}><Icon name="close" size={16} /></button>
    </div>
  );
}
