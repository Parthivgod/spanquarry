import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
const errors = [];
const requests = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => errors.push(String(error)));
page.on('request', (request) => requests.push(request.url()));

const span = (traceId, spanId, parentSpanId, name, endTime = '2026-09-10T12:00:01.000Z') => ({
  trace_id: traceId,
  span_id: spanId,
  parent_span_id: parentSpanId,
  span_type: parentSpanId ? 'tool_call' : 'delegation',
  name,
  input: { fixture: true },
  output: endTime ? { ok: true } : null,
  start_time: '2026-09-10T12:00:00.000Z',
  end_time: endTime,
  status: { status: 'success', exception_details: null },
  token_usage: null,
  agent_id: `${name}-agent`,
  delegation_chain: [],
  hop_number: parentSpanId ? 1 : 0,
  progress_fingerprint: null,
});

const trace = (traceId, label) => ({
  trace_id: traceId,
  spans: [span(traceId, `${traceId}-root`, null, `${label}_router`), span(traceId, `${traceId}-tool`, `${traceId}-root`, `${label}_tool`)],
  start_time: '2026-09-10T12:00:00.000Z',
  end_time: '2026-09-10T12:00:01.000Z',
  status: 'success',
  anomalies: null,
});

const summaries = [
  { trace_id: 'history-latest', start_time: '2026-09-10T12:00:00.000Z', end_time: '2026-09-10T12:00:01.000Z', is_complete: true, status: 'success' },
  { trace_id: 'history-older', start_time: '2026-09-09T12:00:00.000Z', end_time: '2026-09-09T12:00:01.000Z', is_complete: true, status: 'success' },
];

await page.route('**/traces', (route) => route.fulfill({ json: { trace_ids: summaries.map((item) => item.trace_id), traces: summaries } }));
await page.route('**/stats', (route) => route.fulfill({ json: {
  total_traces: 42,
  anomalous_traces: 7,
  uptime_seconds: 7_200,
  generated_at: '2026-09-10T12:00:00.000Z',
} }));
await page.route('**/history/**', (route) => {
  const traceId = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1));
  return route.fulfill({ json: trace(traceId, traceId === 'history-older' ? 'older' : 'latest') });
});

let liveSocket;
await page.routeWebSocket(/\/ws(?:\?.*)?$/, (socket) => {
  liveSocket = socket;
});

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
  await page.locator('.mode-banner--replay').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 2);
  assert(await page.locator('.react-flow__node').count() === 2, 'Default replay did not render through TraceGraph.');
  const metricsText = await page.locator('.app__metrics').innerText();
  assert(metricsText.includes('CURRENT TRACE'), 'Current Trace metrics were not rendered.');
  assert(!metricsText.includes('ALL TIME'), 'All Time metrics remained in the canvas strip.');
  assert(!metricsText.includes('BACKEND UPTIME'), 'Backend Uptime remained in the frontend.');
  const metricsBox = await page.locator('.app__metrics').boundingBox();
  const currentGroupBox = await page.locator('.app__metric-group').boundingBox();
  assert(metricsBox && currentGroupBox, 'Current Trace metrics were not measurable.');
  assert(Math.abs(currentGroupBox.x - metricsBox.x - 20) < 1, 'Current Trace metrics are not aligned to the 20px left inset.');

  const systemHealth = page.getByRole('button', { name: /System Health/ });
  await systemHealth.click();
  const globalStats = page.getByRole('dialog', { name: 'Global system statistics' });
  await globalStats.waitFor();
  const globalStatsText = await globalStats.innerText();
  assert(globalStatsText.includes('TOTAL TRACES') && globalStatsText.includes('42'), 'Total Traces was not rendered in the popover.');
  assert(globalStatsText.includes('FLAGGED TRACES') && globalStatsText.includes('7'), 'Flagged Traces was not rendered in the popover.');
  assert(!globalStatsText.includes('UPTIME'), 'Backend Uptime remained in the global stats popover.');
  await page.keyboard.press('Escape');
  await globalStats.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.classList.contains('app__system-health'));
  assert(await systemHealth.evaluate((element) => element === document.activeElement), 'Popover did not restore focus to its trigger.');

  const minimapStyle = await page.locator('.app__minimap').evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, borderWidth: style.borderTopWidth };
  });
  assert(minimapStyle.background.includes('0.82'), 'MiniMap did not receive the translucent background plate.');
  assert(minimapStyle.borderWidth === '1px', 'MiniMap plate did not receive a 1px border.');

  const firstNode = page.locator('.agent-node').first();
  const zoomOut = page.locator('.react-flow__controls-zoomout');
  for (let attempt = 0; attempt < 8 && await firstNode.getAttribute('data-semantic-zoom') !== 'compact'; attempt += 1) {
    await zoomOut.click();
  }
  await page.waitForFunction(() => document.querySelector('.agent-node')?.getAttribute('data-semantic-zoom') === 'compact');
  assert(await firstNode.locator('.agent-node__name').count() === 1, 'Semantic zoom hid the primary title.');
  assert(await firstNode.locator('.agent-node__status-chip').count() === 1, 'Semantic zoom hid the status icon.');
  assert(await firstNode.locator('.agent-node__type').count() === 0, 'Semantic zoom retained the node type sub-label.');
  assert(await firstNode.locator('.agent-node__meta').count() === 0, 'Semantic zoom retained secondary metadata.');
  const zoomIn = page.locator('.react-flow__controls-zoomin');
  for (let attempt = 0; attempt < 8 && await firstNode.getAttribute('data-semantic-zoom') !== 'detailed'; attempt += 1) {
    await zoomIn.click();
  }
  await page.waitForFunction(() => document.querySelector('.agent-node')?.getAttribute('data-semantic-zoom') === 'detailed');

  await page.waitForFunction(() => Boolean(document.querySelector('.app__connection--connected')));
  liveSocket.send(JSON.stringify(span('live-one', 'live-one-root', null, 'live_router', null)));
  await page.locator('.mode-banner--live').waitFor();
  assert((await page.locator('.app__run-id').innerText()).includes('live-one'), 'First live event did not select its trace.');

  liveSocket.send(JSON.stringify(span('live-one', 'live-one-root', null, 'live_router')));
  await page.waitForTimeout(3_300);
  await page.locator('.mode-banner--replay').waitFor();

  await page.locator('select[aria-label="Trace to replay"]').selectOption('history-older');
  await page.waitForFunction(() => document.querySelector('.app__run-id')?.textContent?.includes('history-older'));
  liveSocket.send(JSON.stringify(span('live-two', 'live-two-root', null, 'new_live_router', null)));
  await page.waitForTimeout(200);
  assert(await page.locator('.mode-banner--replay').count() === 1, 'Pinned replay was interrupted by a live event.');
  assert((await page.locator('.app__run-id').innerText()).includes('history-older'), 'Pinned replay changed traces.');

  await page.getByRole('button', { name: 'Run Simulated Demo' }).click();
  await page.locator('.mode-banner--simulated').waitFor();
  await page.locator('.app__playback').waitFor();
  assert(await page.locator('#dashboard-header').getByRole('button', { name: 'Restart' }).count() === 0, 'Restart remained in the header.');
  assert(await page.locator('.app__playback').getByRole('button', { name: 'Stop' }).count() === 1, 'Running playback omitted Stop.');
  await page.waitForTimeout(6_700);
  assert((await page.locator('.mode-banner').innerText()).includes('Complete'), 'Simulation did not remain in its complete state.');
  assert(await page.locator('.react-flow__node').count() === 4, 'Simulation did not render four normalized nodes.');
  assert(await page.locator('.agent-node--anomalous').count() === 1, 'Simulation did not render exactly one anomaly.');
  assert(await page.locator('.app__playback').getByRole('button', { name: 'Stop' }).count() === 0, 'Complete playback retained Stop.');

  const anomalousNode = page.locator('.agent-node--anomalous');
  for (let attempt = 0; attempt < 8 && await anomalousNode.getAttribute('data-semantic-zoom') !== 'compact'; attempt += 1) {
    await zoomOut.click();
  }
  assert(await anomalousNode.locator('.alert-badge').count() === 1, 'Semantic zoom hid the anomaly badge.');
  for (let attempt = 0; attempt < 8 && await anomalousNode.getAttribute('data-semantic-zoom') !== 'detailed'; attempt += 1) {
    await zoomIn.click();
  }

  const centeredPlaybackBox = await page.locator('.app__playback').boundingBox();
  await page.locator('.agent-node--anomalous').click();
  await page.locator('#inspect-panel').waitFor();
  await page.waitForTimeout(300);
  const evidenceMetricBox = await page.locator('.anomaly-panel__bar-metric').boundingBox();
  const evidenceValueBox = await page.locator('.anomaly-panel__bar-value').boundingBox();
  const evidenceLabelsBox = await page.locator('.anomaly-panel__bar-labels').boundingBox();
  const evidenceBarBox = await page.locator('.anomaly-panel__bar').boundingBox();
  assert(evidenceMetricBox && evidenceValueBox && evidenceLabelsBox && evidenceBarBox, 'Threshold evidence was not measurable.');
  assert(
    evidenceMetricBox.x + evidenceMetricBox.width <= evidenceValueBox.x,
    'Threshold metric label overlaps its numeric value.',
  );
  assert(
    evidenceBarBox.y - (evidenceLabelsBox.y + evidenceLabelsBox.height) >= 15,
    'Threshold caption does not have reserved space above the bar.',
  );
  const shiftedPlaybackBox = await page.locator('.app__playback').boundingBox();
  const inspectPanelBox = await page.locator('.inspect-panel__content').boundingBox();
  assert(centeredPlaybackBox && shiftedPlaybackBox && inspectPanelBox, 'Playback or inspect panel was not measurable.');
  assert(shiftedPlaybackBox.x < centeredPlaybackBox.x - 150, 'Playback did not recenter within the usable graph area.');
  assert(shiftedPlaybackBox.x + shiftedPlaybackBox.width < inspectPanelBox.x, 'Playback overlaps the inspect panel.');
  await page.getByRole('button', { name: 'Close panel' }).click();
  if (process.env.SPANQUARRY_SCREENSHOT_PATH) {
    await page.screenshot({ path: process.env.SPANQUARRY_SCREENSHOT_PATH, fullPage: true });
  }

  await page.getByRole('button', { name: 'Restart' }).click();
  await page.waitForTimeout(900);
  await page.getByRole('button', { name: 'Stop' }).click();
  const stoppedCount = await page.locator('.react-flow__node').count();
  await page.waitForTimeout(1_000);
  assert((await page.locator('.mode-banner').innerText()).includes('Stopped'), 'Stop did not update simulation state.');
  assert(await page.locator('.react-flow__node').count() === stoppedCount, 'Stopped simulation continued emitting events.');
  assert(await page.locator('.app__playback').getByRole('button', { name: 'Stop' }).count() === 0, 'Stopped playback retained Stop.');

  await page.getByRole('button', { name: 'Exit' }).click();
  await page.locator('.mode-banner--replay').waitFor();
  assert(requests.every((url) => !url.includes('/ingest')), 'Simulation touched the ingestion API.');
  assert(errors.length === 0, `Browser errors: ${errors.join(' | ')}`);

  const fallbackPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await fallbackPage.route('**/traces', (route) => route.fulfill({ status: 503, body: 'offline' }));
  await fallbackPage.route('**/stats', (route) => route.fulfill({ status: 503, body: 'offline' }));
  await fallbackPage.routeWebSocket(/\/ws(?:\?.*)?$/, () => {});
  await fallbackPage.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
  await fallbackPage.locator('.mode-banner--replay').waitFor();
  await fallbackPage.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 4);
  assert((await fallbackPage.locator('.mode-banner').innerText()).includes('bundled support-triage session'), 'Bundled replay fallback was not identified.');
  await fallbackPage.getByRole('button', { name: /System Health/ }).click();
  assert(
    (await fallbackPage.getByRole('dialog', { name: 'Global system statistics' }).innerText()).includes('Bundled fallback statistics'),
    'Static stats fallback was not labeled.',
  );
  await fallbackPage.close();
  console.log('STATE-MACHINE: PASS');
} finally {
  await browser.close();
}
