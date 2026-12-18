// HMID (Hiring-Manager Intelligence Database) stats — shared queries for the
// /admin/hmid dashboard and /api/hm/stats. Read-only against schema `hmid`
// in the same Postgres instance as the app's own data.

import { all, one } from '@/db/pool';

const S = 'hmid';

export type HmidStats = {
  totals: {
    companies: number; requisitions: number; people: number;
    contacts: number; emails: number;
  };
  contactsByType: Record<string, number>;
  emailsByStatus: Record<string, number>;
  coverage: { crawledCompanies: number; withContact: number; pct: number };
  boardYield: { ats_type: string; orgs: number; reqs: number }[];
  queue: Record<string, number>;
  growth: { day: string; contacts: number }[];
  series: { day: string; companies: number; reqs: number; people: number; contacts: number }[];
  growthDays: number;
};

export async function getHmidStats(days = 7): Promise<HmidStats> {
  const safeDays = [7, 14, 30].includes(days) ? days : 7;
  const [totals, byType, byStatus, coverage, boardYield, queue, series] = await Promise.all([
    one<{ companies: string; requisitions: string; people: string; contacts: string; emails: string }>(
      `SELECT
         (SELECT count(*) FROM ${S}.companies) AS companies,
         (SELECT count(*) FROM ${S}.requisitions) AS requisitions,
         (SELECT count(*) FROM ${S}.people) AS people,
         (SELECT count(*) FROM ${S}.contacts) AS contacts,
         (SELECT count(*) FROM ${S}.contacts WHERE email IS NOT NULL) AS emails`),
    all<{ role_type: string; n: string }>(
      `SELECT role_type, count(*) AS n FROM ${S}.contacts GROUP BY 1 ORDER BY 2 DESC`),
    all<{ email_status: string; n: string }>(
      `SELECT email_status, count(*) AS n FROM ${S}.contacts WHERE email IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`),
    one<{ crawled: string; with_contact: string }>(
      `SELECT
         (SELECT count(*) FROM ${S}.companies WHERE last_jd_scan IS NOT NULL) AS crawled,
         (SELECT count(DISTINCT company_id) FROM ${S}.contacts) AS with_contact`),
    all<{ ats_type: string; orgs: string; reqs: string }>(
      `SELECT co.ats_type, count(DISTINCT co.id) AS orgs, count(r.id) AS reqs
         FROM ${S}.companies co LEFT JOIN ${S}.requisitions r ON r.company_id = co.id
        GROUP BY 1 ORDER BY orgs DESC`),
    all<{ state: string; n: string }>(
      `SELECT state, count(*) AS n FROM ${S}.org_queue GROUP BY 1 ORDER BY 2 DESC`),
    all<{ day: string; companies: string; reqs: string; people: string; contacts: string }>(
      `SELECT to_char(d::date, 'MM-DD') AS day,
         (SELECT count(*) FROM ${S}.companies WHERE created_at::date = d::date) AS companies,
         (SELECT count(*) FROM ${S}.requisitions WHERE first_seen::date = d::date) AS reqs,
         (SELECT count(*) FROM ${S}.people WHERE created_at::date = d::date) AS people,
         (SELECT count(*) FROM ${S}.contacts WHERE created_at::date = d::date) AS contacts
       FROM generate_series(now() - ($1 || ' days')::interval, now(), '1 day') d
       ORDER BY d::date`, [String(safeDays)]),
  ]);

  if (!totals || !coverage) throw new Error('hmid stats: aggregate query returned no row');

  const crawled = Number(coverage.crawled);
  const withContact = Number(coverage.with_contact);
  const kv = (rows: { [k: string]: unknown }[], key: string, val: string) =>
    rows.reduce<Record<string, number>>((acc, r) => { acc[String(r[key])] = Number(r[val]); return acc; }, {});
  const n = (v: string) => Number(v);

  return {
    totals: {
      companies: Number(totals.companies),
      requisitions: Number(totals.requisitions),
      people: Number(totals.people),
      contacts: Number(totals.contacts),
      emails: Number(totals.emails),
    },
    contactsByType: kv(byType, 'role_type', 'n'),
    emailsByStatus: kv(byStatus, 'email_status', 'n'),
    coverage: { crawledCompanies: crawled, withContact, pct: crawled ? Math.round((withContact / crawled) * 100) : 0 },
    boardYield: boardYield.map(r => ({ ats_type: r.ats_type, orgs: Number(r.orgs), reqs: Number(r.reqs) })),
    queue: kv(queue, 'state', 'n'),
    series: series.map(r => ({ day: r.day, companies: n(r.companies), reqs: n(r.reqs), people: n(r.people), contacts: n(r.contacts) })),
    growth: series.map(r => ({ day: r.day, contacts: n(r.contacts) })),
    growthDays: safeDays,
  };
}
