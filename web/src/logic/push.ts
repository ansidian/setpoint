// Web Push on this device, as rules: the label a device is listed by ("iPhone · Safari") and what
// Settings › Notifications says about this device.

export interface Browser {
  userAgent: string;
  // iPadOS asks for desktop pages: its Safari says "Macintosh", and only touch tells it apart.
  maxTouchPoints: number;
}

const isIos = ({userAgent, maxTouchPoints}: Browser) => /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);

/** "iPhone · Safari", "Mac · Chrome", "Windows · Edge". */
export function deviceLabel(browser: Browser): string {
  const ua = browser.userAgent;
  const device = /iPhone|iPod/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (isIos(browser) && /Macintosh/.test(ua)) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'Browser';
  const app = /Edg(A|iOS)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  return app ? `${device} · ${app}` : device;
}

export interface PushPlace extends Browser {
  // The installed Home Screen app (navigator.standalone).
  standalone: boolean;
  hasPush: boolean;
  permission: NotificationPermission | null;
  subscribed: boolean;
}

/**
 * This device: `on` with a subscription; `allow` where a tap can ask; `denied` once the user said
 * no; `install` in an iPhone's Safari tab, where push needs the Home Screen app; `unsupported`
 * where the browser has no push at all.
 */
export type PushState = 'on' | 'allow' | 'denied' | 'install' | 'unsupported';

export function pushState(place: PushPlace): PushState {
  if (isIos(place) && !place.standalone) return 'install';
  if (!place.hasPush) return 'unsupported';
  if (place.permission === 'denied') return 'denied';
  return place.subscribed && place.permission === 'granted' ? 'on' : 'allow';
}

/** The words under this device's row. */
export function pushStateText(state: PushState, browser: Browser): string {
  switch (state) {
    case 'on': return 'On';
    case 'allow': return 'Off';
    case 'denied': return isIos(browser) ? 'Turned off in iOS Settings › Notifications › Setpoint' : 'Turned off in this browser’s site settings';
    case 'install': return 'Add Setpoint to your Home Screen to get notifications: Share › Add to Home Screen.';
    case 'unsupported': return 'This browser can’t get notifications';
  }
}
