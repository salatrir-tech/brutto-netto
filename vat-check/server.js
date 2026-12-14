'use strict';
// EU VAT number check: format, German check digit, and a live VIES confirmation.
// Rule-based plus one call to the official EU VIES REST service.
const http = require('http');
const https = require('https');

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
const VIES_STATUS_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-status';

const PARAMS = {
  asOf: '2026-12-14',
  viesEndpoint: VIES_URL,
  sources: {
    viesApi: 'https://ec.europa.eu/taxation_customs/vies/rest-api/technicalInformation/CONTENT',
    viesContract: 'https://ec.europa.eu/assets/taxud/vow-information/swagger_publicVAT.yaml',
    germanCheckDigit: 'ISO 7064 MOD 11,10 as used for the German USt-IdNr',
  },
  formats: {
    AT: '^U[0-9]{8}$',
    BE: '^0[0-9]{9}$',
    BG: '^[0-9]{9,10}$',
    CY: '^[0-9]{8}[A-Z]$',
    CZ: '^[0-9]{8,10}$',
    DE: '^[0-9]{9}$',
    DK: '^[0-9]{8}$',
    EE: '^[0-9]{9}$',
    EL: '^[0-9]{9}$',
    ES: '^[0-9A-Z][0-9]{7}[0-9A-Z]$',
    FI: '^[0-9]{8}$',
    FR: '^[0-9A-Z]{2}[0-9]{9}$',
    HR: '^[0-9]{11}$',
    HU: '^[0-9]{8}$',
    IE: '^[0-9][A-Z0-9+*][0-9]{5}[A-Z]$',
    IT: '^[0-9]{11}$',
    LT: '^([0-9]{9}|[0-9]{12})$',
    LU: '^[0-9]{8}$',
    LV: '^[0-9]{11}$',
    MT: '^[0-9]{8}$',
    NL: '^[0-9]{9}B[0-9]{2}$',
    PL: '^[0-9]{10}$',
    PT: '^[0-9]{9}$',
    RO: '^[0-9]{2,10}$',
    SE: '^[0-9]{12}$',
    SI: '^[0-9]{8}$',
    SK: '^[0-9]{10}$',
  },
};

function round2(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

// ISO 7064 MOD 11,10 check digit, as used by the German USt-IdNr
function germanCheckDigit(firstEight) {
  let p = 10;
  for (const ch of firstEight) {
    let s = (Number(ch) + p) % 10;
    if (s === 0) s = 10;
    p = (2 * s) % 11;
  }
  let c = 11 - p;
  if (c === 10) c = 0;
  return c;
}

function normalizeVatNumber(raw) {
  return String(raw || '').toUpperCase().replace(/[\s.\-\/]/g, '');
}

function splitVatNumber(value) {
  const match = /^([A-Z]{2})(.*)$/.exec(value);
  if (!match) return { countryCode: null, number: value };
  const countryCode = match[1] === 'GR' ? 'EL' : match[1];
  return { countryCode, number: match[2] };
}

function checkFormat(countryCode, number) {
  const pattern = PARAMS.formats[countryCode];
  if (!pattern) return { supported: false, valid: false };
  return { supported: true, valid: new RegExp(pattern).test(number) };
}

function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Accept: 'application/json' },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('vies returned ' + res.statusCode));
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error('vies returned an unreadable answer'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('vies did not answer within ' + timeoutMs + ' ms')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function check(input) {
  const raw = input.vatNumber || ((input.countryCode || '') + (input.number || ''));
  const normalized = normalizeVatNumber(raw);
  if (!normalized) return { ok: false, errors: ['give vatNumber, for example DE129273398'] };

  let { countryCode, number } = splitVatNumber(normalized);
  if (!countryCode && input.countryCode) {
    countryCode = String(input.countryCode).toUpperCase();
    number = normalized;
  }
  if (!countryCode) return { ok: false, errors: ['the country code is missing; send the number with its two letter prefix'] };

  if (!number) return { ok: false, errors: ['the national part of the VAT number is empty'] };

  const format = checkFormat(countryCode, number);
  if (!format.supported) {
    return { ok: false, errors: ['country code ' + countryCode + ' is not in the EU VAT list this service supports'], supportedCountries: Object.keys(PARAMS.formats) };
  }
  let checkDigit = null;
  if (countryCode === 'DE' && format.supported && format.valid) {
    const expected = germanCheckDigit(number.slice(0, 8));
    checkDigit = { expected, actual: Number(number[8]), valid: expected === Number(number[8]) };
  }

  const result = {
    ok: true,
    asOf: PARAMS.asOf,
    input: { vatNumber: normalized, countryCode, number },
    format,
    checkDigit,
    vies: { checked: false, valid: null, available: null },
  };

  const wantLive = input.vies === undefined ? true : Boolean(input.vies);
  if (!wantLive) {
    result.notes = ['VIES was not called because vies was set to false.'];
    return result;
  }

  try {
    const answer = await postJson(VIES_URL, { countryCode, vatNumber: number }, Number(input.timeoutMs || 12000));
    result.vies = {
      checked: true,
      available: true,
      valid: Boolean(answer.valid),
      name: answer.name && answer.name !== '---' ? answer.name : null,
      address: answer.address && answer.address !== '---' ? answer.address : null,
      requestDate: answer.requestDate || null,
      requestIdentifier: answer.requestIdentifier || null,
      source: VIES_URL,
    };
  } catch (error) {
    result.vies = {
      checked: true,
      available: false,
      valid: null,
      reason: error.message,
      source: VIES_URL,
      statusEndpoint: VIES_STATUS_URL,
    };
    result.notes = ['VIES could not be reached, so only the format and check digit results are given. VIES has scheduled downtimes.'];
  }

  if (result.vies.available && result.vies.valid === false && checkDigit && checkDigit.valid === false) {
    result.notes = ['The check digit already fails, so the number cannot be a valid German USt-IdNr. VIES confirms it is not registered.'];
  }
  if (result.vies.available && result.vies.valid === false && (!checkDigit || checkDigit.valid)) {
    result.notes = ['The format is plausible but the number is not registered as valid in VIES at the time of the request.'];
  }
  return result;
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
    return send(res, 200, { status: 'ok', service: 'vat-number-check' });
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
    const result = await check(body);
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
module.exports = { check, germanCheckDigit, checkFormat, normalizeVatNumber };
