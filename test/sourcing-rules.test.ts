// Sourcing-rules compiler tests — pure logic, no DB needed.
//
// Run: npm test   (tsx --test test/sourcing-rules.test.ts)
//
// Covers the full predicate: role whitelist, exclude_roles override, company
// vetoes (normalized), gov veto, hybrid/travel blockers, foreign-location
// reject for US rules, remote-evidence requirement, age gate, unique-company
// cap, and lenient parsing with legacy fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileRules,
  capUniqueCompanies,
  normCompany,
  parseSourcingRules,
  DEFAULT_RULES,
} from '../lib/sourcingRules';

const NOW = Date.parse('2026-11-30T00:00:00Z');

function job(over: Record<string, unknown> = {}) {
  return {
    title: 'Software Engineer',
    company: 'Acme Inc',
    location: 'Remote - United States',
    description: 'Build things. Fully remote.',
    date_posted: new Date(NOW - 86_400_000).toISOString(), // 1 day old
    ...over,
  };
}

test('role whitelist: matching phrase passes, non-matching rejects', () => {
  const pass = compileRules({ roles: ['software engineer'], remote_only: false, locations: [] });
  assert.equal(pass(job()), null);
  assert.match(pass(job({ title: 'Data Engineer' })) ?? '', /not in whitelist/);
});

test('exclude_roles override wins over whitelist', () => {
  const rule = compileRules({
    roles: ['engineer'],
    exclude_roles: ['data engineer'],
    remote_only: false,
    locations: [],
  });
  assert.equal(rule(job()), null);
  assert.match(rule(job({ title: 'Senior Data Engineer' })) ?? '', /role excluded/);
});

test('company vetoes match normalized variants (trailing space, Inc, case)', () => {
  const rule = compileRules({
    exclude_companies: ['Acme Inc'],
    remote_only: false,
    locations: [],
  });
  assert.match(rule(job()) ?? '', /company vetoed/);
  assert.match(rule(job({ company: '  ACME, LLC.  ' })) ?? '', /company vetoed/);
  assert.equal(rule(job({ company: 'Beta Corp' })), null);
});

test('normCompany strips legal suffixes and punctuation', () => {
  assert.equal(normCompany(' Acme, Inc. '), 'acme');
  assert.equal(normCompany('ACME LLC'), 'acme');
  assert.equal(normCompany('zeta-works ltd.'), 'zeta works');
});

test('gov veto: government roles rejected by default, allowed when gov_jobs', () => {
  const seq = compileRules({ remote_only: false, locations: [] });
  assert.match(seq(job({ company: 'U.S. Army Corps of Engineers' })) ?? '', /government/);
  const withGov = compileRules({ gov_jobs: true, remote_only: false, locations: [] });
  assert.equal(withGov(job({ company: 'U.S. Army Corps of Engineers' })), null);
});

test('hybrid/onsite/travel blockers always veto', () => {
  const rule = compileRules({ remote_only: false, locations: [] });
  assert.match(rule(job({ description: 'Hybrid work model in NYC.' })) ?? '', /hybrid/);
  assert.match(rule(job({ title: 'Software Engineer (On-site)' })) ?? '', /hybrid/);
  assert.match(rule(job({ description: 'Occasional travel to the office.' })) ?? '', /travel/);
});

test('US rules reject explicit foreign locations', () => {
  const rule = compileRules({
    roles: ['software engineer'],
    locations: ['United States'],
    remote_only: false,
  });
  assert.equal(rule(job({ location: 'Toronto, Ontario, Canada' })), 'foreign location');
  assert.equal(rule(job({ location: 'London, UK' })), 'foreign location');
  // US-named multi-country passes
  assert.equal(rule(job({ location: 'Remote (United States or Canada)' })), null);
});

test('remote_only requires remote evidence in location or description', () => {
  const rule = compileRules({ remote_only: true, locations: [] });
  const plain = { description: 'Build things.' }; // no remote wording
  assert.equal(rule(job({ ...plain, location: 'New York, NY' })), 'no remote evidence');
  assert.equal(rule(job({ ...plain, location: 'New York, NY', description: 'Fully remote role.' })), null);
  assert.equal(rule(job({ ...plain, location: 'Remote' })), null);
});

test('age gate rejects stale postings beyond max_age_days', () => {
  const rule = compileRules({ max_age_days: 7, remote_only: false, locations: [] });
  assert.equal(rule(job({ date_posted: new Date(NOW - 3 * 86_400_000).toISOString() }), NOW), null);
  assert.match(rule(job({ date_posted: new Date(NOW - 30 * 86_400_000).toISOString() }), NOW) ?? '', /older/);
});

test('missing title or company rejects', () => {
  const rule = compileRules({ remote_only: false, locations: [] });
  assert.equal(rule(job({ title: '' })), 'missing title or company');
  assert.equal(rule(job({ company: '  ' })), 'missing title or company');
});

test('capUniqueCompanies returns at most max, stable order, dedupes normalized', () => {
  const jobs = [
    job({ company: 'Acme Inc' }),
    job({ company: 'acme, llc.' }),
    job({ company: 'Beta' }),
    job({ company: 'Gamma' }),
  ];
  const capped = capUniqueCompanies(jobs, 2);
  assert.equal(capped.length, 2);
  assert.equal(capped[0].company, 'Acme Inc');
  assert.equal(capped[1].company, 'Beta');
});

test('parseSourcingRules is lenient: missing keys fall back, weird types don-t throw', () => {
  const r = parseSourcingRules(null);
  assert.deepEqual(r, DEFAULT_RULES);
  const partial = parseSourcingRules({ roles: 'not-an-array', max_age_days: -5 });
  assert.deepEqual(partial.roles, []);
  assert.equal(partial.max_age_days, DEFAULT_RULES.max_age_days);
  const good = parseSourcingRules({ roles: ['backend'], max_age_days: 14, remote_only: false });
  assert.deepEqual(good.roles, ['backend']);
  assert.equal(good.max_age_days, 14);
  assert.equal(good.remote_only, false);
});