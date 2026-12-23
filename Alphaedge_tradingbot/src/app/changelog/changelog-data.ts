// Product changelog shown to signed-in viewers at /changelog.
//
// Rules for adding entries:
//  - Publish DECISIONS, not commits. One entry per user-visible outcome —
//    if something was shipped and then reverted, say so as a single entry
//    describing what was learned, not two entries describing churn.
//  - Plain language. No internal jargon, table names or file paths.
//  - Ceiling language only: trading "pauses at +28%". Never phrase any
//    threshold as a promised, projected or expected return.
//  - Keep it coarse. A stale changelog is worse than none.
//  - New entries are DRAFTS. Nothing reaches users until the desk operator
//    publishes it from /changelog. Give every entry a stable `id`; it is the
//    publication key, so editing an id un-publishes the entry.

export type ChangeTag = 'New' | 'Improved' | 'Risk control' | 'Fixed' | 'Evaluated';

export interface ChangeEntry {
  id: string;     // stable slug — NEVER change once published, it is the publish key
  date: string;   // ISO date, groups the entries
  tag: ChangeTag;
  title: string;
  body: string;
}

export const TAG_STYLE: Record<ChangeTag, string> = {
  'New': 'azure',
  'Improved': 'violet',
  'Risk control': 'gold',
  'Fixed': 'win',
  'Evaluated': 'dim',
};

export const CHANGELOG: ChangeEntry[] = [
  // ---------------------------------------------------------------- 23 Dec
  {
    date: '2026-12-23',
    id: 'withdraw-cutoff-friday-utc',
    tag: 'Improved',
    title: 'Weekly profit share moves to Friday 00:00 UTC',
    body: 'From 1 January 2027 each week closes at Friday 00:00 UTC and the invoice is raised at 00:30 UTC. The cycle closing on 24 December at 18:30 UTC is unchanged. The week after it runs 5.5 hours longer to line up with the new cutoff, and no profit is billed twice.',
  },
  {
    date: '2026-12-23',
    id: 'all-times-utc',
    tag: 'Fixed',
    title: 'Every time on the platform is now UTC',
    body: 'The trade log, clocks, daily P&L calendar and withdraw desk used to mix UTC, India time and your own device time, so one trade could show two different times. Everything is now shown in UTC. Calendar days also run midnight to midnight UTC, so daily totals may shift slightly between neighbouring days. No trade or balance changed.',
  },
  // ---------------------------------------------------------------- 22 Dec
  {
    date: '2026-12-22',
    id: 'withdraw-cycle-friday',
    tag: 'Improved',
    title: 'Weekly profit share now settles on Friday',
    body: 'The withdraw cycle moved from Monday to Friday. Each week now closes at Thursday 18:30 UTC (the start of Friday in India) and the invoice is raised at 19:00 UTC. The first new cycle closes on 24 December; nothing already invoiced is billed again.',
  },
  // ---------------------------------------------------------------- 21 Dec
  {
    date: '2026-12-21',
    id: 'analytics-renamed-console-pnl-calendar',
    tag: 'New',
    title: 'Analytics is now Console, with a daily P&L calendar',
    body: 'The analytics page moved to /console (old links redirect). It opens with a calendar of realised profit and loss, one square per UTC day, shaded by size, filterable by tier, symbol, side and date range. Hover a day for its result; click it to see that day on its own.',
  },
  // ---------------------------------------------------------------- 26 Jul
  {
    date: '2026-07-26',
    id: 'access-management-moved-to-its-own-page',
    tag: 'Improved',
    title: 'Access management moved to its own page',
    body: 'Approving and managing desk access now has a dedicated screen with search, filters by status and paging, rather than a growing list on the main dashboard. Operator-facing only — it does not change anything you see on the desk.',
  },
  {
    date: '2026-07-26',
    id: 'desk-now-advances-every-round-around-the-clock',
    tag: 'Fixed',
    title: 'The desk now evaluates every round, around the clock',
    body: 'Rounds are assessed every 5 minutes as designed. Previously the engine only advanced while someone had the dashboard open, so quiet overnight hours skipped rounds — roughly a quarter of them over a full day. A scheduled heartbeat now drives it continuously whether or not anyone is watching. Note that the engine still only enters a round when it sees a genuine edge, so you will continue to see rounds pass without a trade; that is the conviction filter working, not downtime.',
  },

  // ---------------------------------------------------------------- 25 Jul
  {
    date: '2026-07-25',
    id: 'daily-profit-ceiling-of-28',
    tag: 'New',
    title: 'Daily profit ceiling of +28%',
    body: 'When a level gains 28% in a day it stops trading and holds the gain until the next reset, showing a TARGET HIT badge. This is a ceiling at which we stop — reaching it is never promised or guaranteed, and many days will not come close.',
  },
  {
    date: '2026-07-25',
    id: 'gold-lane-replaces-the-demo-tile',
    tag: 'New',
    title: 'GOLD lane replaces the Demo tile',
    body: 'The first tile is now GOLD: the uncapped lane, with no trade quota, no profit ceiling and no daily stop, running 24x7. Because it is uncapped it swings harder in both directions than Level 1-3, so treat it as a showcase of the raw engine rather than a preview of a subscription level.',
  },
  {
    date: '2026-07-25',
    id: 'loss-stop-now-reopens-on-a-rolling-24-hours',
    tag: 'Risk control',
    title: 'Loss stop now reopens on a rolling 24 hours',
    body: 'A level that drops 15% pauses for exactly 24 hours instead of waiting for a fixed clock time, then resumes with its stop threshold recalculated from the new balance. That recalculation is what prevents repeated stops from compounding inside a single day.',
  },
  {
    date: '2026-07-25',
    id: 'strategy-analytics-opened-to-everyone',
    tag: 'New',
    title: 'Strategy Analytics opened to everyone',
    body: 'The full performance page is now available to every signed-in user from the ANALYTICS button: hit rate, profit factor, expectancy, average win versus loss, maximum drawdown, win and loss streaks, and breakdowns by asset, by BUY/SELL and by level. Nothing is filtered — drawdowns and losing streaks sit next to the wins.',
  },
  {
    date: '2026-07-25',
    id: 'equity-curve-now-readable-point-by-point',
    tag: 'Improved',
    title: 'Equity curve now readable point by point',
    body: 'Moving the pointer across the equity curve shows the exact cumulative position at that moment, plus the individual trade behind it — timestamp, asset, side, outcome and its own profit or loss.',
  },
  {
    date: '2026-07-25',
    id: 'the-trading-day-now-rolls-at-00-00-utc',
    tag: 'Improved',
    title: 'The trading day now rolls at 00:00 UTC',
    body: 'Previously 13:00 UTC. Trade quotas and the daily profit ceiling now reset together at midnight UTC, so every level starts each calendar day fresh.',
  },
  {
    date: '2026-07-25',
    id: 'profit-ceiling-could-release-itself-mid-day',
    tag: 'Fixed',
    title: 'Profit ceiling could release itself mid-day',
    body: 'A level that reached its daily ceiling could start trading again if positions already open then settled at a loss and pulled the day back under the threshold. Once a level reaches its ceiling it is now finished for the day, as intended.',
  },

  // ---------------------------------------------------------------- 24 Jul
  {
    date: '2026-07-24',
    id: 'automatic-daily-loss-stop-on-every-level',
    tag: 'Risk control',
    title: 'Automatic daily loss stop on every level',
    body: 'If a level loses more than 15% of the balance it started the day with, it stops trading automatically and shows a countdown. It was added after a sharp market selloff, and it caps what any single bad run can cost without anyone needing to intervene.',
  },
  {
    date: '2026-07-24',
    id: 'individual-markets-can-now-be-paused',
    tag: 'Risk control',
    title: 'Individual markets can now be paused',
    body: 'Gold, Bitcoin and Ethereum can each be halted independently while the others keep trading. A paused market shows a HALTED tag on its price card, and rounds it sits out are recorded with the reason, so nothing happens silently.',
  },
  {
    date: '2026-07-24',
    id: 'higher-daily-trade-allowances',
    tag: 'Improved',
    title: 'Higher daily trade allowances',
    body: 'Level 1 moved to 50 trades a day, Level 2 to 100 and Level 3 to 250. More trades means more chances to compound — and with the profit ceiling in place, higher levels tend to reach their daily target sooner.',
  },
  {
    date: '2026-07-24',
    id: 'counter-trend-entry-filter-tested-and-rejected',
    tag: 'Evaluated',
    title: 'Counter-trend entry filter — tested and rejected',
    body: 'After a losing run we tested a filter that would skip trades fighting the prevailing hourly move. On two days of data it looked like a clear improvement. Backtested properly across 30 days and roughly 23,000 trades covering both rising and falling markets, the trades it removed turned out to win at the same rate as everything else — adopting it would have cost about 20% of net profit. We did not ship it.',
  },

  // ---------------------------------------------------------------- 23 Jul
  {
    date: '2026-07-23',
    id: 'service-interruption-resolved',
    tag: 'Fixed',
    title: 'Service interruption resolved',
    body: 'The desk was unavailable for a period after our database hit a capacity limit. Service was restored on new infrastructure and the demo ledger restarted from a clean slate. The underlying cause — how much data each dashboard refresh was reading — has been addressed.',
  },
  {
    date: '2026-07-23',
    id: 'lighter-faster-data-layer',
    tag: 'Improved',
    title: 'Lighter, faster data layer',
    body: 'The dashboard now shares a single engine snapshot between viewers instead of every browser querying independently, and the ledger is indexed for the queries the desk actually runs. Same live data, a fraction of the load.',
  },

  // ---------------------------------------------------------------- 21 Jul
  {
    date: '2026-07-21',
    id: 'buy-and-sell-replace-yes-and-no',
    tag: 'Improved',
    title: 'BUY and SELL replace YES and NO',
    body: 'Positions now read BUY (settles above the strike) and SELL (settles at or below), matching standard trading terminology, and sells use the industry-standard red rather than a decorative colour. Existing history was relabelled too, so the whole ledger is consistent.',
  },
  {
    date: '2026-07-21',
    id: 'return-on-capital-shown-on-every-level',
    tag: 'New',
    title: 'Return on capital shown on every level',
    body: 'Each level tile now shows ROCE — realised profit or loss as a percentage of that level’s capital base — directly under the P&L figure, so the return on money actually deployed is visible at a glance.',
  },
  {
    date: '2026-07-21',
    id: 'self-service-access-requests',
    tag: 'New',
    title: 'Self-service access requests',
    body: 'New users sign in with Google and complete a short form instead of waiting to be added manually. Requests reach the desk operator with the context needed to approve them quickly.',
  },
];
