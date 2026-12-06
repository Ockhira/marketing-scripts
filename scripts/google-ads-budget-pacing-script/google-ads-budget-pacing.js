/**
 * Google Ads budget pacing review
 * Read-only account access; writes a review sheet.
 * Run it safely: run it in Preview against one account and check the Sheet before you schedule it.
 */

const CONFIG = {
  SPREADSHEET_URL: 'PASTE_GOOGLE_SHEET_URL_HERE',
  SHEET_NAME: 'Budget pacing review',
  HIGH_PACING_RATIO: 1.15,
  LOW_PACING_RATIO: 0.85,
  MIN_COMPLETE_DAYS: 3,
  MIN_MONTH_TO_DATE_COST: 1,
  CAMPAIGN_NAME_CONTAINS: '',
};

function main() {
  validateConfig();
  const today = new Date();
  const period = getCompletedMonthPeriod(today);
  if (period.completeDays < CONFIG.MIN_COMPLETE_DAYS) {
    console.log('Stopped: only %s complete day(s) in the month.', period.completeDays);
    return;
  }

  const rows = fetchCampaignDailyRows(period.start, period.end);
  const summaries = summarizeCampaignRows(rows, period, CONFIG);
  writeReviewSheet(summaries, period);
  console.log('Wrote %s campaign row(s).', summaries.length);
}

function validateConfig() {
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\//.test(CONFIG.SPREADSHEET_URL)) {
    throw new Error('Replace SPREADSHEET_URL with a Google Sheet URL.');
  }
  if (!(CONFIG.LOW_PACING_RATIO > 0 && CONFIG.LOW_PACING_RATIO < 1)) {
    throw new Error('LOW_PACING_RATIO must be between 0 and 1.');
  }
  if (CONFIG.HIGH_PACING_RATIO <= 1) {
    throw new Error('HIGH_PACING_RATIO must be greater than 1.');
  }
}

function fetchCampaignDailyRows(startDate, endDate) {
  const nameFilter = CONFIG.CAMPAIGN_NAME_CONTAINS
    ? " AND campaign.name LIKE '%" + escapeGaql(CONFIG.CAMPAIGN_NAME_CONTAINS) + "%'"
    : '';
  const query = [
    'SELECT campaign.id, campaign.name, campaign.status,',
    'campaign_budget.amount_micros, metrics.cost_micros, segments.date',
    'FROM campaign',
    "WHERE campaign.status = 'ENABLED'",
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND segments.date BETWEEN '" + formatDate(startDate) + "' AND '" + formatDate(endDate) + "'",
    nameFilter,
  ].join(' ');

  const output = [];
  const results = AdsApp.search(query);
  while (results.hasNext()) {
    const row = results.next();
    output.push({
      id: String(row.campaign.id),
      name: row.campaign.name,
      date: row.segments.date,
      cost: Number(row.metrics.costMicros || 0) / 1000000,
      dailyBudget: Number(row.campaignBudget.amountMicros || 0) / 1000000,
    });
  }
  return output;
}

function summarizeCampaignRows(rows, period, config) {
  const byCampaign = {};
  rows.forEach(function (row) {
    if (!byCampaign[row.id]) {
      byCampaign[row.id] = {
        id: row.id,
        name: row.name,
        dailyBudget: row.dailyBudget,
        monthToDateCost: 0,
        recentCost: 0,
      };
    }
    const item = byCampaign[row.id];
    item.dailyBudget = row.dailyBudget;
    item.monthToDateCost += row.cost;
    if (daysBetween(parseDate(row.date), period.end) < 7) item.recentCost += row.cost;
  });

  return Object.keys(byCampaign).map(function (id) {
    const item = byCampaign[id];
    const recentWindow = Math.min(7, period.completeDays);
    const recentDailyPace = item.recentCost / recentWindow;
    const projectedMonthEnd = item.monthToDateCost + recentDailyPace * period.remainingDays;
    const monthlyReference = item.dailyBudget * 30.4;
    const pacingRatio = monthlyReference > 0 ? projectedMonthEnd / monthlyReference : 0;
    return {
      campaignId: item.id,
      campaign: item.name,
      dailyBudget: round2(item.dailyBudget),
      monthToDateCost: round2(item.monthToDateCost),
      recentDailyPace: round2(recentDailyPace),
      projectedMonthEnd: round2(projectedMonthEnd),
      monthlyReference: round2(monthlyReference),
      pacingRatio: round4(pacingRatio),
      status: classifyPacing(pacingRatio, item.monthToDateCost, period.completeDays, config),
    };
  }).sort(function (a, b) { return b.pacingRatio - a.pacingRatio; });
}

function classifyPacing(ratio, cost, completeDays, config) {
  if (completeDays < config.MIN_COMPLETE_DAYS || cost < config.MIN_MONTH_TO_DATE_COST) return 'INSUFFICIENT_DATA';
  if (ratio >= config.HIGH_PACING_RATIO) return 'REVIEW_HIGH';
  if (ratio <= config.LOW_PACING_RATIO) return 'REVIEW_LOW';
  return 'ON_TRACK';
}

function writeReviewSheet(summaries, period) {
  const spreadsheet = SpreadsheetApp.openByUrl(CONFIG.SPREADSHEET_URL);
  const sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME) || spreadsheet.insertSheet(CONFIG.SHEET_NAME);
  sheet.clearContents();
  const header = ['Run date', 'Campaign ID', 'Campaign', 'Daily budget', 'MTD cost', 'Recent daily pace', 'Projected month-end', '30.4x reference', 'Pacing', 'Status', 'Human note'];
  const runDate = formatDate(new Date());
  const values = [header].concat(summaries.map(function (x) {
    return [runDate, x.campaignId, x.campaign, x.dailyBudget, x.monthToDateCost, x.recentDailyPace, x.projectedMonthEnd, x.monthlyReference, x.pacingRatio, x.status, ''];
  }));
  sheet.getRange(1, 1, values.length, header.length).setValues(values);
  sheet.setFrozenRows(1);
  if (values.length > 1) {
    sheet.getRange(2, 4, values.length - 1, 5).setNumberFormat('0.00');
    sheet.getRange(2, 9, values.length - 1, 1).setNumberFormat('0.0%');
  }
  sheet.autoResizeColumns(1, header.length);
  sheet.getRange('A1').setNote('Directional pacing through ' + formatDate(period.end) + '. Current daily budget is used as the reference.');
}

function getCompletedMonthPeriod(today) {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const completeDays = Math.max(0, end.getDate());
  return { start: start, end: end, completeDays: completeDays, remainingDays: Math.max(0, daysInMonth - completeDays) };
}

function formatDate(date) {
  return Utilities.formatDate(date, AdsApp.currentAccount().getTimeZone(), 'yyyy-MM-dd');
}

function parseDate(value) {
  const parts = value.split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function daysBetween(a, b) {
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}

function escapeGaql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function round2(value) { return Math.round(value * 100) / 100; }
function round4(value) { return Math.round(value * 10000) / 10000; }

if (typeof module !== 'undefined') {
  module.exports = { summarizeCampaignRows, classifyPacing, getCompletedMonthPeriod, daysBetween, round2, round4 };
}

