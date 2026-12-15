const realAssert = require('assert');

// Every executed assertion is recorded as one reported test case.
const results = [];
const nameUsage = new Map();

function resolveMessage(args, messageIndex) {
  const candidate = args[messageIndex];
  if (typeof candidate === 'string' && candidate.trim() !== '') {
    return candidate;
  }
  if (candidate && typeof candidate === 'object' && typeof candidate.message === 'string' && candidate.message.trim() !== '') {
    return candidate.message;
  }
  return null;
}

function uniqueName(base) {
  const clean = String(base).replace(/\s+/g, ' ').trim() || 'unnamed assertion';
  const seen = (nameUsage.get(clean) || 0) + 1;
  nameUsage.set(clean, seen);
  return seen > 1 ? clean + ' (' + seen + ')' : clean;
}

function record(name, status, error, startedAt) {
  const elapsedSeconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
  results.push({ name: name, status: status, error: error || null, time: elapsedSeconds });
}

function wrap(fn, messageIndex) {
  return function wrappedAssert() {
    const args = Array.prototype.slice.call(arguments);
    const startedAt = process.hrtime.bigint();
    const name = uniqueName(resolveMessage(args, messageIndex) || ('assertion #' + (results.length + 1)));
    try {
      const result = fn.apply(this, args);
      record(name, 'passed', null, startedAt);
      return result;
    } catch (error) {
      record(name, 'failed', error, startedAt);
      throw error;
    }
  };
}

const instrumentedAssert = wrap(realAssert, 1);
const messageIndexByMethod = {
  fail: 0,
  ok: 1,
  strictEqual: 2,
  notStrictEqual: 2,
  deepStrictEqual: 2,
  notDeepStrictEqual: 2,
  deepEqual: 2,
  notDeepEqual: 2,
  equal: 2,
  notEqual: 2,
  throws: 2,
  doesNotThrow: 2,
};
for (const key of Object.keys(realAssert)) {
  const value = realAssert[key];
  if (typeof value !== 'function') {
    instrumentedAssert[key] = value;
    continue;
  }
  const messageIndex = Object.prototype.hasOwnProperty.call(messageIndexByMethod, key) ? messageIndexByMethod[key] : 2;
  instrumentedAssert[key] = wrap(value, messageIndex);
}

module.exports = { assert: instrumentedAssert, results: results };
