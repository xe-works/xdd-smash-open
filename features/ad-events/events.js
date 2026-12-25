// The events of a banner and the fields each one carries. The tracking service
// lets through only what is declared here, so this is also what a handler gets.
//
// Times are milliseconds. `ms` counts from the moment the ad's markup ran.

const touch = { ago: 'number', trusted: 'boolean', kind: 'string', x: 'number', y: 'number', hold: 'number', moved: 'number' };

export const EVENTS = {
  // The script ran inside the ad. Not a show: an ad is often loaded ahead.
  load: { mraid: 'boolean', w: 'number', h: 'number', vis: 'string' },
  // The ad has a box and is on screen. `via` is who said so: mraid, io, load.
  show: { via: 'string', ms: 'number', w: 'number', h: 'number' },
  // Half of it was in view for a second.
  view: { ms: 'number', sinceShown: 'number', ratio: 'number' },
  // A frame inside the ad took the focus. Not a click, see README.
  focus: { ms: 'number', sinceShown: 'number', touchAgo: 'number', vis: 'string' },
  // `how`: link, mraid, window, leave.
  click: { how: 'string', trusted: 'boolean', ms: 'number', sinceShown: 'number', sinceSeen: 'number', ratio: 'number', vis: 'string', touch },
  // `why`: hidden, pagehide, closed. `focus`: a frame held the focus at the end.
  end: { why: 'string', ms: 'number', sinceShown: 'number', onMs: 'number', best: 'number', clicks: 'number', touches: 'number', touchAgo: 'number', focus: 'boolean' },
};

// A touch older than this did not cause the click it is reported with.
export const TOUCH_WINDOW_MS = 2000;

export const touched = data => data.touch?.trusted === true && data.touch.ago <= TOUCH_WINDOW_MS;
