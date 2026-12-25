import { defineCounter, defineHistogram } from '../../core/metrics.js';
import { touched } from './events.js';

const eventsTotal = defineCounter('smash_ad_events_total', 'Banner events other than clicks', ['client', 'endpoint_id', 'event']);
const clicksTotal = defineCounter('smash_ad_clicks_total', 'Banner clicks by how they were noticed and whether a touch came with them', ['client', 'endpoint_id', 'how', 'touch']);
const clickDelay = defineHistogram('smash_ad_click_delay_milliseconds', 'Time from the show of a banner to a click on it', ['client', 'endpoint_id'], [100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 300000]);

const HOW = ['link', 'mraid', 'window', 'leave'];

export function record({ event, data, context }) {
  const labels = { client: context?.client ?? 'unknown', endpoint_id: context?.dspEndpoint ?? context?.dsp ?? 'unknown' };
  if (event !== 'click') {
    eventsTotal.inc({ ...labels, event });
    return;
  }
  clicksTotal.inc({ ...labels, how: HOW.includes(data.how) ? data.how : 'other', touch: touched(data) ? 'yes' : 'no' });
  if (data.sinceShown >= 0) clickDelay.observe(labels, data.sinceShown);
}
