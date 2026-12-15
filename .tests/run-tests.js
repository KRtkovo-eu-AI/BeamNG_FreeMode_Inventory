const fs = require('fs');
const path = require('path');
const assertionResults = require('./assertReporter').results;

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function xmlAttributeValue(value) {
  return xmlEscape(String(value).replace(/[\r\n]+/g, ' '));
}

function wrapCdata(value) {
  return `<![CDATA[${value.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`;
}

const start = process.hrtime.bigint();
let failure = null;

try {
  require(path.join(__dirname, 'vehiclePartsPainting.test.js'));
} catch (error) {
  failure = error instanceof Error ? error : new Error(String(error));
}

const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;

const reportsDir = path.resolve(__dirname, '../.reports');
fs.mkdirSync(reportsDir, { recursive: true });

const suiteName = 'vehiclePartsPainting';
const testName = 'vehiclePartsPainting';

// Each executed assertion is reported as its own test case. A non-assertion
// error (or a load failure before any assertion ran) is reported as one
// additional failed test case so the report always reflects the failure.
const testCases = assertionResults.slice();
const hasAssertionFailure = testCases.some(function (testCase) { return testCase.status === 'failed'; });
if (failure && !hasAssertionFailure) {
  testCases.push({ name: testName, status: 'failed', error: failure, time: durationSeconds });
}
const failureCount = testCases.filter(function (testCase) { return testCase.status === 'failed'; }).length;

let testCasesXml = '';
for (const testCase of testCases) {
  const timeValue = typeof testCase.time === 'number' && isFinite(testCase.time) ? testCase.time.toFixed(6) : '0.000000';
  const opening = `    <testcase classname="${suiteName}" name="${xmlAttributeValue(testCase.name)}" time="${timeValue}"`;
  if (testCase.status === 'failed' && testCase.error) {
    const failureMessage = testCase.error.message || String(testCase.error);
    const failureType = testCase.error.name || 'Error';
    const failureBody = wrapCdata(testCase.error.stack || String(testCase.error));
    testCasesXml += opening + `>\n      <failure message="${xmlAttributeValue(failureMessage)}" type="${xmlAttributeValue(failureType)}">${failureBody}</failure>\n    </testcase>`;
  } else {
    testCasesXml += opening + '/>';
  }
  testCasesXml += '\n';
}

const timestamp = new Date().toISOString();
const timeString = durationSeconds.toFixed(3);

const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n  <testsuite name="${suiteName}" tests="${testCases.length}" failures="${failureCount}" errors="0" skipped="0" timestamp="${timestamp}" time="${timeString}">\n${testCasesXml}  </testsuite>\n</testsuites>\n`;

fs.writeFileSync(path.join(reportsDir, 'junit.xml'), xml, 'utf8');

if (failure) {
  console.error(failure.stack || failure.message || failure);
  process.exit(1);
}

if (failureCount > 0) {
  process.exit(1);
}
