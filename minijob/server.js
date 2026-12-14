'use strict';
// German minijob and minimum wage checker, 2026 rules. Rule-based, no external calls.
const http = require('http');

const PARAMS = {
  asOf: '2026-01-01',
  minimumWage: {
    2026: 13.9,
    2027: 14.6,
  },
  minijobMonthlyThreshold: 603.0,
  minijobYearlyThreshold: 7236.0,
  midijobLowerThreshold: 603.01,
  midijobUpperThreshold: 2000.0,
  employerFlatRates: {
    health: 13.0,
    pension: 15.0,
    flatIncomeTax: 2.0,
  },
  employeePensionRateIfNotExempt: 18.6,
  sources: {
    minimumWage: 'https://www.bundesregierung.de/breg-de/schwerpunkte/wirksam-regieren/mindestlohn-steigt-2391010',
    minijobThresholds: 'https://magazin.minijob-zentrale.de/minijob-2026-aenderungen/',
    socialInsuranceValues: 'https://www.aok.de/fk/tools/weitere-inhalte/beitraege-und-rechengroessen-der-sozialversicherung/sv-werte/',
  },
};

function round2(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function check(input) {
  const errors = [];
  const wage = Number(input.hourlyWage);
  const hours = Number(input.hoursPerMonth);
  let gross = Number(input.monthlyGross);

  const hasWage = isFinite(wage) && wage > 0;
  const hasHours = isFinite(hours) && hours > 0;
  if (!isFinite(gross) || gross <= 0) {
    if (hasWage && hasHours) {
      gross = wage * hours;
    } else {
      errors.push('give monthlyGross, or hourlyWage together with hoursPerMonth');
    }
  }
  if (hasWage && hasHours && isFinite(Number(input.monthlyGross)) && Number(input.monthlyGross) > 0) {
    const implied = wage * hours;
    if (Math.abs(implied - Number(input.monthlyGross)) > 0.01) {
      errors.push('monthlyGross does not match hourlyWage times hoursPerMonth; send only one of them');
    }
  }
  if (errors.length) return { ok: false, errors };

  const year = Number(input.year || 2026);
  const minimumWage = PARAMS.minimumWage[year];
  if (!minimumWage) {
    return { ok: false, errors: ['year must be 2026 or 2027'] };
  }

  const effectiveHourlyWage = hasWage && hasHours ? wage : gross / (hasHours ? hours : 1);
  const minijob = gross <= PARAMS.minijobMonthlyThreshold;
  const midijob = gross > PARAMS.minijobMonthlyThreshold && gross <= PARAMS.midijobUpperThreshold;
  const employerRate = (PARAMS.employerFlatRates.health + PARAMS.employerFlatRates.pension + PARAMS.employerFlatRates.flatIncomeTax) / 100;
  const employerFlatCost = minijob ? gross * employerRate : 0;
  const exemptFromPension = input.pensionExempt === undefined ? true : Boolean(input.pensionExempt);
  const employeePension = minijob && !exemptFromPension ? gross * (PARAMS.employeePensionRateIfNotExempt / 100) : 0;

  return {
    ok: true,
    asOf: PARAMS.asOf,
    year,
    input: {
      monthlyGross: round2(gross),
      hourlyWage: hasWage ? round2(wage) : null,
      hoursPerMonth: hasHours ? round2(hours) : null,
      effectiveHourlyWage: round2(effectiveHourlyWage),
    },
    minimumWage: {
      amount: minimumWage,
      compliant: hasWage && hasHours ? wage >= minimumWage : null,
      shortfallPerHour: hasWage && hasHours && wage < minimumWage ? round2(minimumWage - wage) : 0,
      maxHoursPerMonthAtMinimumWage: round2(PARAMS.minijobMonthlyThreshold / minimumWage),
    },
    status: {
      minijob,
      midijob,
      regularEmployment: gross > PARAMS.midijobUpperThreshold,
      monthlyThreshold: PARAMS.minijobMonthlyThreshold,
      yearlyThreshold: PARAMS.minijobYearlyThreshold,
      headroomToThreshold: round2(Math.max(0, PARAMS.minijobMonthlyThreshold - gross)),
      exceedsThresholdBy: round2(Math.max(0, gross - PARAMS.minijobMonthlyThreshold)),
      exceedsYearlyThreshold: gross * 12 > PARAMS.minijobYearlyThreshold,
    },
    cost: {
      gross: round2(gross),
      employerFlatRatePercent: minijob ? employerRate * 100 : 0,
      employerFlatContribution: round2(employerFlatCost),
      employerTotalCost: round2(gross + employerFlatCost),
      employeePensionContribution: round2(employeePension),
      employeeNetIfPensionExempt: round2(minijob ? gross : null),
    },
    notes: [
      'Minijob means the monthly pay stays at or below 603 euro in 2026; the yearly figure is 7,236 euro.',
      'The employer flat rates are 13 percent health, 15 percent pension and 2 percent flat income tax; U1, U2 and the insolvency levy are not included.',
      'A minijob is exempt from employee health, care and unemployment contributions, and from pension contributions unless the employee opts in.',
      'Pay above 603 and up to 2,000 euro a month is a midijob with reduced employee contributions; this endpoint reports the status and does not compute midijob contributions.',
      'Whether the 2 percent flat tax or individual taxation is cheaper depends on the employee other income; this is not tax advice.',
    ],
  };
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), 'Access-Control-Allow-Origin': '*' });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 100000) reject(new Error('body too large')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    return send(res, 200, { status: 'ok', service: 'minijob-mindestlohn-2026' });
  }
  if (req.method === 'GET' && url.pathname === '/parameters') {
    return send(res, 200, PARAMS);
  }
  if (req.method === 'POST' && (url.pathname === '/check' || url.pathname === '/')) {
    let body;
    try {
      body = JSON.parse((await readBody(req)) || '{}');
    } catch (e) {
      return send(res, 400, { ok: false, errors: ['body must be valid JSON'] });
    }
    const result = check(body);
    return send(res, result.ok ? 200 : 422, result);
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
    return res.end();
  }
  return send(res, 404, { ok: false, errors: ['not found'] });
});

const port = process.env.PORT || 3000;
if (require.main === module) {
  server.listen(port, () => console.log('listening on ' + port));
}
module.exports = { check, PARAMS };
