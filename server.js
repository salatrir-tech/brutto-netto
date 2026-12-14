'use strict';
// German gross-to-net salary estimator, tax year 2026.
// Rule-based. No external calls. Values are from the sources listed in PARAMS.
const http = require('http');

const PARAMS = {
  taxYear: 2026,
  asOf: '2026-01-01',
  sources: {
    incomeTaxTariff: 'https://ksth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/IV-Tarif-31-34b/Paragraf-32a/inhalt.html',
    socialInsurance: 'https://www.aok.de/fk/tools/weitere-inhalte/beitraege-und-rechengroessen-der-sozialversicherung/sv-werte/',
    contributionRates: 'https://www.aok.de/fk/tools/weitere-inhalte/beitraege-und-rechengroessen-der-sozialversicherung/beitragssaetze/',
    solidarity: 'https://www.tk.de/firmenkunden/versicherung/beitraege-faq-und-mehr/beitragssaetze/solidaritaetszuschlag-2075802',
    minijob: 'https://magazin.minijob-zentrale.de/minijob-2026-aenderungen/',
  },
  // Beitragsbemessungsgrenzen, monthly EUR
  bbgHealthCare: 5812.5,
  bbgPension: 8450.0,
  // employee shares, percent
  healthGeneral: 14.6,
  healthAverageAdditional: 2.9,
  pension: 18.6,
  unemployment: 2.6,
  careBase: 3.6,
  careChildlessSurcharge: 0.6,
  // thresholds
  minijobMonthly: 603.0,
  midijobUpperMonthly: 2000.0,
  basicAllowance: 12348,
  singleParentAllowance: 4260,
  sonderausgaben: 36,
  employeeLumpSum: 1230,
  solidarityFreeLimit: 20350,
  solidarityRate: 5.5,
  solidarityMitigationRate: 11.9,
  churchTaxBavariaBadenWuerttemberg: 8,
  churchTaxOther: 9,
};

function round2(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

// § 32a EStG, tax year 2026. Input is the annual taxable income in EUR.
function incomeTaxTariff2026(zve) {
  const x = Math.floor(zve);
  if (x <= 12348) return 0;
  if (x <= 17799) {
    const y = (x - 12348) / 10000;
    return Math.floor((914.51 * y + 1400) * y);
  }
  if (x <= 69878) {
    const z = (x - 17799) / 10000;
    return Math.floor((173.1 * z + 2397) * z + 1034.87);
  }
  if (x <= 277825) return Math.floor(0.42 * x - 11135.63);
  return Math.floor(0.45 * x - 19470.38);
}

function solidaritySurcharge(annualIncomeTax) {
  if (annualIncomeTax <= PARAMS.solidarityFreeLimit) return 0;
  const full = (PARAMS.solidarityRate / 100) * annualIncomeTax;
  const mitigated = (PARAMS.solidarityMitigationRate / 100) * (annualIncomeTax - PARAMS.solidarityFreeLimit);
  return Math.min(full, mitigated);
}

function careEmployeeRate(children, childlessSurcharge) {
  const childrenCount = Math.max(0, Math.floor(children || 0));
  if (childrenCount === 0) {
    return (PARAMS.careBase / 2 + (childlessSurcharge ? PARAMS.careChildlessSurcharge : 0)) / 100;
  }
  const reduction = (childrenCount - 1) * 0.25;
  const rate = PARAMS.careBase / 2 - reduction;
  return Math.max(0.8, rate) / 100;
}

function compute(input) {
  const errors = [];
  const gross = Number(input.grossMonthly);
  if (!isFinite(gross) || gross <= 0) errors.push('grossMonthly must be a positive number of euro');
  const taxClass = Number(input.taxClass || 1);
  if (![1, 2, 3, 4].includes(taxClass)) {
    if ([5, 6].includes(taxClass)) {
      errors.push('taxClass 5 and 6 depend on the spouse income or a second job and are not supported by this endpoint');
    } else {
      errors.push('taxClass must be 1, 2, 3 or 4');
    }
  }
  if (gross > 0 && gross <= PARAMS.minijobMonthly) {
    errors.push('grossMonthly is at or below the 2026 minijob threshold of 603 euro; use the minijob endpoint');
  }
  if (gross > PARAMS.minijobMonthly && gross <= PARAMS.midijobUpperMonthly) {
    errors.push('grossMonthly is in the 2026 midijob range (603.01 to 2000 euro), where reduced employee contributions apply; this endpoint does not compute midijob');
  }
  if (errors.length) return { ok: false, errors };

  const children = Math.max(0, Math.floor(Number(input.children || 0)));
  const childless = children === 0 && Number(input.age || 30) >= 23;
  const additionalRate = input.kvZusatzbeitrag === undefined ? PARAMS.healthAverageAdditional : Number(input.kvZusatzbeitrag);
  const state = String(input.federalState || '').toUpperCase();
  const churchTax = Boolean(input.churchTax);

  const healthBase = Math.min(gross, PARAMS.bbgHealthCare);
  const pensionBase = Math.min(gross, PARAMS.bbgPension);

  const healthEmployee = healthBase * ((PARAMS.healthGeneral / 2 + additionalRate / 2) / 100);
  const pensionEmployee = pensionBase * ((PARAMS.pension / 2) / 100);
  const unemploymentEmployee = pensionBase * ((PARAMS.unemployment / 2) / 100);
  const careEmployee = healthBase * careEmployeeRate(children, childless);

  const employeeSocial = healthEmployee + pensionEmployee + unemploymentEmployee + careEmployee;
  const annualGross = gross * 12;
  const annualSocial = employeeSocial * 12;

  // Payroll deductible provision: pension, health and care shares count, unemployment insurance does not.
  const provisionEmployee = healthEmployee + pensionEmployee + careEmployee;
  let taxableAnnual = annualGross - provisionEmployee * 12 - PARAMS.employeeLumpSum - PARAMS.sonderausgaben;
  if (taxClass === 2) taxableAnnual -= PARAMS.singleParentAllowance;
  if (taxableAnnual < 0) taxableAnnual = 0;

  const annualTax = taxClass === 3
    ? 2 * incomeTaxTariff2026(taxableAnnual / 2)
    : incomeTaxTariff2026(taxableAnnual);

  const monthlyTax = annualTax / 12;
  const monthlySolidarity = solidaritySurcharge(annualTax) / 12;
  const churchRate = churchTax ? (state === 'BY' || state === 'BW' ? PARAMS.churchTaxBavariaBadenWuerttemberg : PARAMS.churchTaxOther) : 0;
  const monthlyChurchTax = churchTax ? (monthlyTax * churchRate) / 100 : 0;

  const net = gross - employeeSocial - monthlyTax - monthlySolidarity - monthlyChurchTax;

  // employer side, for total cost
  const employerHealth = healthBase * ((PARAMS.healthGeneral / 2 + additionalRate / 2) / 100);
  const employerPension = pensionBase * ((PARAMS.pension / 2) / 100);
  const employerUnemployment = pensionBase * ((PARAMS.unemployment / 2) / 100);
  const employerCare = healthBase * ((PARAMS.careBase / 2) / 100);
  const employerCost = gross + employerHealth + employerPension + employerUnemployment + employerCare;

  return {
    ok: true,
    taxYear: PARAMS.taxYear,
    asOf: PARAMS.asOf,
    input: { grossMonthly: round2(gross), taxClass, children, childlessSurcharge: childless, kvZusatzbeitrag: additionalRate, churchTax, federalState: state || null },
    monthly: {
      gross: round2(gross),
      incomeTax: round2(monthlyTax),
      solidaritySurcharge: round2(monthlySolidarity),
      churchTax: round2(monthlyChurchTax),
      employeeSocialInsurance: {
        health: round2(healthEmployee),
        pension: round2(pensionEmployee),
        unemployment: round2(employerUnemployment * 0 + unemploymentEmployee),
        care: round2(careEmployee),
        total: round2(employeeSocial),
      },
      net: round2(net),
      employer: {
        health: round2(employerHealth),
        pension: round2(employerPension),
        unemployment: round2(employerUnemployment),
        care: round2(employerCare),
        totalCost: round2(employerCost),
      },
      deductions: round2(gross - net),
      netShareOfGross: round2((net / gross) * 100),
    },
    yearly: {
      gross: round2(annualGross),
      employeeSocial: round2(annualSocial),
      incomeTax: round2(annualTax),
      solidaritySurcharge: round2(solidaritySurcharge(annualTax)),
      taxableIncomeUsed: round2(taxableAnnual),
    },
    notes: [
      'Estimate for a statutory health insurance employee with no other income and no private insurance.',
      'Income tax is annualised: the annual tariff is applied to the annual taxable income and divided by twelve.',
      'The deductible provision is the employee pension, health and care shares; unemployment insurance is not deductible, which is what the payroll Vorsorgepauschale does too.',
      'The employee lump sum of 1,230 euro a year and the 36 euro special expenses lump sum are applied.',
      'Employer cost excludes U1, U2 and insolvency levy.',
    ],
  };
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 100000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    return send(res, 200, { status: 'ok', service: 'brutto-netto-2026', taxYear: PARAMS.taxYear });
  }
  if (req.method === 'GET' && url.pathname === '/parameters') {
    return send(res, 200, PARAMS);
  }
  if (req.method === 'POST' && (url.pathname === '/calc' || url.pathname === '/')) {
    let body;
    try {
      body = JSON.parse(await readBody(req) || '{}');
    } catch (e) {
      return send(res, 400, { ok: false, errors: ['body must be valid JSON'] });
    }
    const result = compute(body);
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
module.exports = { compute, incomeTaxTariff2026, solidaritySurcharge, PARAMS };
