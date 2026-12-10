import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resolveRange, buildChartOptions, computeShift, initOverview, loadRange } from '../../cmd/pvs-ui/static/js/overview.js';
import { state } from '../../cmd/pvs-ui/static/js/state.js';

// Fix "now" so date-math tests are deterministic.
// 2024-07-10 is a Wednesday (day-of-week 3).
const FIXED_NOW = new Date('2024-07-10T15:00:00');
beforeEach(() => { vi.setSystemTime(FIXED_NOW); });

describe('resolveRange', () => {
  it('today: since = midnight, until = now', () => {
    const { since, until, label } = resolveRange('today');
    const midnight = Math.floor(new Date(2024, 6, 10) / 1000);
    expect(since).toBe(midnight);
    expect(until).toBeCloseTo(Math.floor(FIXED_NOW / 1000), -1);
    expect(label).toBe('Today');
  });

  it('this_week: since = Sunday midnight', () => {
    const { since, label } = resolveRange('this_week');
    // 2024-07-10 is Wed; Sunday of this week is 2024-07-07
    const sunday = Math.floor(new Date(2024, 6, 7) / 1000);
    expect(since).toBe(sunday);
    expect(label).toContain('–'); // date range format
  });

  it('this_month: since = first of month', () => {
    const { since, label } = resolveRange('this_month');
    expect(since).toBe(Math.floor(new Date(2024, 6, 1) / 1000));
    expect(label).toContain('2024'); // month name + year
  });

  it('this_year: since = Jan 1', () => {
    const { since, label } = resolveRange('this_year');
    expect(since).toBe(Math.floor(new Date(2024, 0, 1) / 1000));
    expect(label).toBe('2024');
  });

  it('past_24h: since = now - 86400', () => {
    const { since, until, label } = resolveRange('past_24h');
    expect(until - since).toBe(86400);
    expect(label).toContain('–'); // date range format
  });

  it('past_7d: window is exactly 7 days', () => {
    const { since, until } = resolveRange('past_7d');
    expect(until - since).toBe(7 * 86400);
  });

  it('past_30d: window is exactly 30 days', () => {
    const { since, until } = resolveRange('past_30d');
    expect(until - since).toBe(30 * 86400);
  });

  it('past_year: since = same day last year', () => {
    const { since, label } = resolveRange('past_year');
    expect(since).toBe(Math.floor(new Date(2023, 6, 10) / 1000));
    expect(label).toContain('–'); // date range format
  });

  it('lifetime: since = 0', () => {
    const { since, label } = resolveRange('lifetime');
    expect(since).toBe(0);
    expect(label).toBe('Lifetime');
  });

  it('custom: uses provided datetimes as-is (no end-of-day padding)', () => {
    const { since, until, label } = resolveRange('custom', '2024-06-01T08:00', '2024-06-30T17:30');
    expect(since).toBe(Math.floor(new Date('2024-06-01T08:00') / 1000));
    expect(until).toBe(Math.floor(new Date('2024-06-30T17:30') / 1000));
    expect(label).toContain('–');
    expect(label).toMatch(/\d{1,2}:\d{2}/); // a sub-day range still shows times
  });

  it('custom: collapses to a date-only label when it spans exactly whole days', () => {
    const { label } = resolveRange('custom', '2024-06-01T00:00', '2024-06-03T00:00');
    expect(label).toContain('–');
    expect(label).not.toMatch(/\d{1,2}:\d{2}/); // whole days: no time-of-day shown
  });

  it('unknown range falls back to today', () => {
    const { label } = resolveRange('bogus');
    expect(label).toBe('Today');
  });
});

// A configured site timezone should bucket by the site's calendar day, not
// the test runner's own (UTC here) — this is the #96 fix: a viewer in a
// different timezone from the PVS6 must still see the site's "today".
describe('resolveRange with a configured site timezone', () => {
  afterEach(() => { state.siteTimezone = undefined; });

  it('today: midnight is the site\'s midnight, not the runner\'s', () => {
    state.siteTimezone = 'America/Los_Angeles';
    const { since, until } = resolveRange('today');
    // 2024-07-10 00:00 PDT (UTC-7 in July) is 07:00 UTC — 7 hours after the
    // runner's own midnight (2024-07-10T00:00:00Z), which is what the old
    // browser-local bucketing would have used instead.
    expect(since).toBe(Math.floor(new Date('2024-07-10T07:00:00Z') / 1000));
    expect(until).toBeCloseTo(Math.floor(FIXED_NOW / 1000), -1);
  });

  it('this_week: Sunday midnight computed in the site zone', () => {
    state.siteTimezone = 'America/Los_Angeles';
    const { since } = resolveRange('this_week');
    expect(since).toBe(Math.floor(new Date('2024-07-07T07:00:00Z') / 1000));
  });

  it('this_month: the 1st computed in the site zone', () => {
    state.siteTimezone = 'America/Los_Angeles';
    const { since } = resolveRange('this_month');
    expect(since).toBe(Math.floor(new Date('2024-07-01T07:00:00Z') / 1000));
  });
});

describe('buildChartOptions', () => {
  const series = [
    { t: 1000000, s: 1.2345, l: 0.987 },
    { t: 1000060, s: null,   l: 1.0   },
  ];

  it('maps solar data and rounds to 3 decimals', () => {
    const opts = buildChartOptions(series, 'Today', 1000000, 1001000);
    expect(opts.series[0].data[0]).toEqual([1000000, 1.234]);
    expect(opts.series[0].data[1]).toEqual([1000060, null]);
  });

  it('maps load data', () => {
    const opts = buildChartOptions(series, 'Today', 1000000, 1001000);
    expect(opts.series[1].data[0]).toEqual([1000000, 0.987]);
    expect(opts.series[1].data[1]).toEqual([1000060, 1.0]);
  });

  it('sets xAxis min/max from since/until (ms)', () => {
    const opts = buildChartOptions(series, 'Today', 1000, 2000);
    expect(opts.xAxis.min).toBe(1000 * 1000);
    expect(opts.xAxis.max).toBe(2000 * 1000);
  });

  it('renders in the browser timezone when no site timezone is configured', () => {
    const opts = buildChartOptions(series, 'Today', 0, 1);
    expect(opts.time).toEqual({ useUTC: false });
  });

  it('renders in the site timezone when one is configured (see #96)', () => {
    state.siteTimezone = 'America/Los_Angeles';
    try {
      const opts = buildChartOptions(series, 'Today', 0, 1);
      expect(opts.time).toEqual({ timezone: 'America/Los_Angeles' });
    } finally {
      state.siteTimezone = undefined;
    }
  });

  it('production series is area type in amber', () => {
    const opts = buildChartOptions(series, 'Today', 0, 1);
    expect(opts.series[0].type).toBe('area');
    expect(opts.series[0].color).toBe('#f59e0b');
  });

  it('usage series is line type in blue', () => {
    const opts = buildChartOptions(series, 'Today', 0, 1);
    expect(opts.series[1].type).toBe('line');
    expect(opts.series[1].color).toBe('#60a5fa');
  });

  it('includes accessibility description with range label', () => {
    const opts = buildChartOptions(series, 'This Week', 0, 1);
    expect(opts.accessibility.description).toContain('This Week');
  });

  it('disables exporting', () => {
    const opts = buildChartOptions(series, 'Today', 0, 1);
    expect(opts.exporting.enabled).toBe(false);
  });

  // Drags 90.5s–200s on a Live chart, with the reload answered by `response`.
  async function dragWith(response) {
    const card = id => '<div><span id="' + id + '"></span></div>';
    document.body.innerHTML =
      '<select id="range-select"><option value="live" selected></option><option value="custom"></option></select>' +
      '<button id="create-event-btn" hidden></button><div id="chart-container"><div id="chart"></div></div>' +
      '<div id="no-data"></div><div id="status"></div>' +
      card('sum-solar') + card('sum-load') + card('sum-avg') +
      '<div id="sum-net-card"><span id="sum-net"></span><span id="sum-net-label"></span>' +
      '<span id="sum-net-arrow"></span><span class="summary-unit"></span></div>';
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);
    state.isLive = true;
    const opts = buildChartOptions(series, 'Today', 0, 1000);
    const result = opts.chart.events.selection({ xAxis: [{ min: 90_500, max: 200_000 }] });
    // Wait for the load to finish (its spinner is removed) and its continuation.
    await vi.waitFor(() => expect(document.querySelector('.loading-overlay')).toBeNull());
    await new Promise(resolve => setTimeout(resolve));
    return { result, fetchMock };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    state.isLive = true;
    state.currentRange = 'today';
  });

  it('selection handler switches to a custom range instead of zooming', async () => {
    const summary = { solar_kwh: 1, load_kwh: 2, net_kwh: 1, avg_solar_kw: 1 };
    const { result, fetchMock } = await dragWith({ ok: true, json: async () => ({ summary, series: [] }) });
    expect(result).toBe(false);
    expect(state.isLive).toBe(false);
    expect(state.currentRange).toBe('custom');
    expect(document.getElementById('range-select').value).toBe('custom');
    // Rounded outward to whole minutes.
    expect(fetchMock.mock.calls[0][0]).toContain('since=60&until=240');
    expect(document.getElementById('create-event-btn').hidden).toBe(false);
  });

  it('does not offer to log an event when the selected range fails to load', async () => {
    await dragWith({ ok: false, status: 500 });
    expect(document.getElementById('status').textContent).toBe('Error: HTTP 500');
    expect(document.getElementById('create-event-btn').hidden).toBe(true);
  });
});

// ── computeShift ─────────────────────────────────────────────
// Anchored to 2024-07-10 15:00 UTC (Wednesday).
// since = midnight 2024-07-10 local = new Date(2024,6,10) / 1000
const DAY = 86400;
const WEEK = 7 * DAY;

describe('computeShift — today/past_24h (1-day window)', () => {
  const since = Math.floor(new Date(2024, 6, 10) / 1000); // midnight Jul 10
  const until = since + DAY;

  it('prev shifts back 1 day and snaps until to end of that day', () => {
    const r = computeShift('today', since, until, -1);
    expect(r.since).toBe(since - DAY);
    expect(r.until).toBe(since - 1);
  });

  it('next shifts forward 1 day and snaps until to end of that day', () => {
    const r = computeShift('today', since, until, +1);
    expect(r.since).toBe(since + DAY);
    expect(r.until).toBe(since + 2 * DAY - 1);
  });

  it('past_24h behaves identically', () => {
    const r = computeShift('past_24h', since, until, -1);
    expect(r.since).toBe(since - DAY);
  });
});

describe('computeShift — this_week/past_7d (7-day window)', () => {
  const since = Math.floor(new Date(2024, 6, 7) / 1000); // Sunday Jul 7
  const until = Math.floor(new Date(2024, 6, 10, 15) / 1000);

  it('prev shifts back 7 days and snaps until to end of that week', () => {
    const r = computeShift('this_week', since, until, -1);
    expect(r.since).toBe(since - WEEK);
    expect(r.until).toBe(since - 1);
  });

  it('past_7d behaves identically', () => {
    const r = computeShift('past_7d', since, until, -1);
    expect(r.since).toBe(since - WEEK);
  });
});

describe('computeShift — this_month (calendar month)', () => {
  const since = Math.floor(new Date(2024, 6, 1) / 1000); // Jul 1
  const until = Math.floor(new Date(2024, 6, 10, 15) / 1000);

  it('prev lands on June 1', () => {
    const r = computeShift('this_month', since, until, -1);
    expect(r.since).toBe(Math.floor(new Date(2024, 5, 1) / 1000));
  });

  it('next lands on August 1', () => {
    const r = computeShift('this_month', since, until, +1);
    expect(r.since).toBe(Math.floor(new Date(2024, 7, 1) / 1000));
  });

  it('crossing year boundary: Jan → Dec previous year', () => {
    const janSince = Math.floor(new Date(2024, 0, 1) / 1000);
    const r = computeShift('this_month', janSince, until, -1);
    expect(r.since).toBe(Math.floor(new Date(2023, 11, 1) / 1000));
  });
});

describe('computeShift — this_year (calendar year)', () => {
  const since = Math.floor(new Date(2024, 0, 1) / 1000);
  const until = Math.floor(new Date(2024, 6, 10, 15) / 1000);

  it('prev lands on 2023-01-01', () => {
    const r = computeShift('this_year', since, until, -1);
    expect(r.since).toBe(Math.floor(new Date(2023, 0, 1) / 1000));
  });

  it('next lands on 2025-01-01', () => {
    const r = computeShift('this_year', since, until, +1);
    expect(r.since).toBe(Math.floor(new Date(2025, 0, 1) / 1000));
  });
});

describe('computeShift — this_month with a configured site timezone', () => {
  afterEach(() => { state.siteTimezone = undefined; });

  it('prev lands on the 1st in the site zone, not the runner\'s', () => {
    state.siteTimezone = 'America/Los_Angeles';
    const since = Math.floor(new Date('2024-07-01T07:00:00Z') / 1000); // Jul 1 00:00 PDT
    const until = Math.floor(new Date(2024, 6, 10, 15) / 1000);
    const r = computeShift('this_month', since, until, -1);
    expect(r.since).toBe(Math.floor(new Date('2024-06-01T07:00:00Z') / 1000)); // Jun 1 00:00 PDT
  });
});

describe('computeShift — past_30d', () => {
  const since = Math.floor(new Date(2024, 6, 10, 15) / 1000) - 30 * DAY;
  const until = Math.floor(new Date(2024, 6, 10, 15) / 1000);

  it('prev shifts back 30 days', () => {
    const r = computeShift('past_30d', since, until, -1);
    expect(r.since).toBe(since - 30 * DAY);
    expect(r.until).toBe(until - 30 * DAY);
  });
});

describe('computeShift — custom/default (shift by duration)', () => {
  const since = 1000000;
  const until = 1000000 + 3 * DAY; // 3-day custom window

  it('prev shifts back by duration', () => {
    const r = computeShift('custom', since, until, -1);
    expect(r.since).toBe(since - 3 * DAY);
    expect(r.until).toBe(until - 3 * DAY);
  });

  it('next shifts forward by duration', () => {
    const r = computeShift('custom', since, until, +1);
    expect(r.since).toBe(since + 3 * DAY);
    expect(r.until).toBe(until + 3 * DAY);
  });
});

describe('From/To pickers', () => {
  const sec = s => new Date(s) / 1000;

  beforeEach(() => {
    const card = id => '<div><span id="' + id + '"></span></div>';
    document.body.innerHTML =
      '<select id="range-select"><option value="custom"></option><option value="lifetime"></option></select>' +
      '<div id="custom-range"><input type="datetime-local" id="custom-since">' +
      '<input type="datetime-local" id="custom-until"><button id="apply-custom"></button></div>' +
      '<button id="prev-range"></button><span id="nav-period"></span><button id="next-range"></button>' +
      '<div id="chart-container"><div id="chart"></div></div><div id="no-data"></div><div id="status"></div>' +
      card('sum-solar') + card('sum-load') + card('sum-avg') +
      '<div id="sum-net-card"><span id="sum-net"></span><span id="sum-net-label"></span>' +
      '<span id="sum-net-arrow"></span><span class="summary-unit"></span></div>';
    const summary = { solar_kwh: 0, load_kwh: 0, net_kwh: 0, avg_solar_kw: 0 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ summary, series: [], earliest_at: '2024-06-18T22:27:00' }),
    }));
    state.isLive = false;
    initOverview();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    state.isLive = true;
    state.currentRange = 'today';
  });

  const value = id => document.getElementById(id).value;
  const loaded = () => vi.waitFor(() => expect(document.querySelector('.loading-overlay')).toBeNull());

  async function apply(since, until) {
    document.getElementById('custom-since').value = since;
    document.getElementById('custom-until').value = until;
    document.getElementById('apply-custom').click();
    await loaded();
  }

  it.each([
    ['entirely before the first reading', '2024-06-05T00:00', '2024-06-06T00:00'],
    ['straddling the first reading', '2024-06-18T00:00', '2024-06-19T00:00'],
    ['after the first reading', '2024-06-20T00:00', '2024-06-21T00:00'],
  ])('Apply keeps the entered range when it is %s', async (_, since, until) => {
    await apply(since, until);
    expect(value('custom-since')).toBe(since);
    expect(value('custom-until')).toBe(until);
    expect(fetch.mock.calls[0][0]).toContain('since=' + sec(since) + '&until=' + sec(until));
  });

  it('Lifetime still starts at the first reading', async () => {
    state.currentRange = 'lifetime';
    await loadRange('lifetime');
    expect(value('custom-since')).toBe('2024-06-18T22:27');
  });
});
