const path = require('path');
const { spawn } = require('child_process');
process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const SUITES = [
  {
    name: 'Phase 6 – Dental Services Regression',
    script: 'scripts/phase6ServiceTest.js',
    summaryPattern: /Phase 6 summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 28,
    phase7ScenariosCovered: 5,
  },
  {
    name: 'Step 7.3 – Treatment Management Service',
    script: 'scripts/treatmentServiceTest.js',
    summaryPattern: /Treatment service summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 18,
    phase7ScenariosCovered: 30,
  },
  {
    name: 'Step 7.4 – Dental Chart Service',
    script: 'scripts/dentalChartServiceTest.js',
    summaryPattern: /Dental Chart summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 40,
    phase7ScenariosCovered: 30,
  },
  {
    name: 'Step 7.5 – Treatment Session Service',
    script: 'scripts/treatmentSessionServiceTest.js',
    summaryPattern: /Treatment Session summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 40,
    phase7ScenariosCovered: 30,
  },
  {
    name: 'Step 7.6/7.7 – Phase 7 REST API & Security (36 Endpoints)',
    script: 'scripts/phase7ApiTest.js',
    summaryPattern: /Phase 7 API summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 40,
    phase7ScenariosCovered: 55,
  },
  {
    name: 'Step 7.8 – Security Gap Closure, Phase 1-5 & Full Clinical Workflow',
    script: 'scripts/phase7SecurityWorkflowTest.js',
    summaryPattern: /Phase 7 Security & Workflow summary:\s*(\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped/i,
    expectedMinPassed: 16,
    phase7ScenariosCovered: 25,
  },
];

function sanitizeOutput(text) {
  return String(text || '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]')
    .replace(/(password|passwd|pwd)=([^&\s]+)/gi, '$1=[redacted]');
}

function isInfrastructureFailure(text) {
  return /querySrv\s+E|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ERR_SSL_TLSV1_ALERT|whitelist|buffering timed out|MongoNetworkError|MongoServerSelectionError|MongoNotConnectedError|MongoPoolClearedError|MongoWaitQueueTimeoutError|Cannot clean up synthetic records without verified DB connection/i.test(
    String(text || '')
  );
}

async function verifyTestDatabaseConnectivity() {
  const uri = process.env.MONGODB_URI_TEST;
  if (!uri) {
    throw new Error('MONGODB_URI_TEST is not configured; cannot execute database-backed tests.');
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 15000,
  });
  const dbName = mongoose.connection.name;
  await mongoose.disconnect();
  if (dbName !== 'dental_care_test') {
    throw new Error(`Connected to wrong database '${dbName}'. Expected 'dental_care_test'.`);
  }
  return dbName;
}

function parseApiEndpointCounts(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const passedMatches = new Set();
  for (const line of lines) {
    const match = line.match(/^PASS:\s*Endpoint\s+([TCS]\d+):/);
    if (match) passedMatches.add(match[1]);
  }
  let t = 0;
  let c = 0;
  let s = 0;
  for (const key of passedMatches) {
    if (key.startsWith('T')) t += 1;
    else if (key.startsWith('C')) c += 1;
    else if (key.startsWith('S')) s += 1;
  }
  return { treatment: t, dentalChart: c, treatmentSession: s, total: t + c + s };
}

function runSuite(suite, timeoutMs = 420000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const backendDir = path.resolve(__dirname, '..');
    const child = spawn(process.execPath, ['--trace-warnings', suite.script], {
      cwd: backendDir,
      env: { ...process.env, NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString();
      stdout += str;
      process.stdout.write(sanitizeOutput(str));
    });

    child.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      stderr += str;
      process.stderr.write(sanitizeOutput(str));
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      const errMsg = sanitizeOutput(err.message);
      resolve({
        name: suite.name,
        script: suite.script,
        status: isInfrastructureFailure(errMsg) ? 'INFRASTRUCTURE_ERROR' : 'FAILED',
        exitCode: 1,
        durationMs: Date.now() - started,
        passed: 0,
        failed: 1,
        skipped: 0,
        timedOut,
        infrastructureFailure: isInfrastructureFailure(errMsg),
        error: errMsg,
        stdout,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const match = stdout.match(suite.summaryPattern);
      const passed = match ? parseInt(match[1], 10) : 0;
      const failed = match ? parseInt(match[2], 10) : (code === 0 ? 0 : 1);
      const skipped = match ? parseInt(match[3], 10) : 0;
      const validSummary = Boolean(match);
      const meetsExpectation = passed >= suite.expectedMinPassed;
      const infra = isInfrastructureFailure(`${stdout}\n${stderr}`);
      const ok = !timedOut && code === 0 && validSummary && failed === 0 && skipped === 0 && meetsExpectation;
      const status = ok ? 'PASSED' : infra ? 'INFRASTRUCTURE_ERROR' : 'FAILED';

      resolve({
        name: suite.name,
        script: suite.script,
        status,
        exitCode: ok ? 0 : (code || 1),
        durationMs,
        passed,
        failed: !validSummary && failed === 0 ? 1 : failed,
        skipped,
        timedOut,
        validSummary,
        meetsExpectation,
        infrastructureFailure: infra,
        endpointCounts: suite.script.includes('phase7ApiTest.js') ? parseApiEndpointCounts(stdout) : null,
        stdout,
      });
    });
  });
}

async function main() {
  const overallStart = Date.now();
  console.log('\n=== Dental Care Phase 7 Comprehensive Test Runner ===');

  const suiteResults = [];
  let infrastructureHalted = false;
  let haltReason = '';
  let lastVerifiedDb = 'unverified';

  for (let i = 0; i < SUITES.length; i += 1) {
    const suite = SUITES[i];
    if (infrastructureHalted) {
      suiteResults.push({
        name: suite.name,
        script: suite.script,
        status: 'BLOCKED',
        exitCode: 1,
        durationMs: 0,
        passed: 0,
        failed: 0,
        skipped: suite.expectedMinPassed,
        phase7ScenariosCovered: 0,
        infrastructureFailure: true,
      });
      continue;
    }

    try {
      lastVerifiedDb = await verifyTestDatabaseConnectivity();
    } catch (connErr) {
      infrastructureHalted = true;
      haltReason = sanitizeOutput(connErr.message);
      console.error(`\nINFRASTRUCTURE HALT before ${suite.name}: ${haltReason}`);
      suiteResults.push({
        name: suite.name,
        script: suite.script,
        status: 'INFRASTRUCTURE_BLOCKED',
        exitCode: 1,
        durationMs: 0,
        passed: 0,
        failed: 0,
        skipped: suite.expectedMinPassed,
        phase7ScenariosCovered: 0,
        infrastructureFailure: true,
      });
      continue;
    }

    console.log(`\n--- Running (${i + 1}/${SUITES.length}) [DB: ${lastVerifiedDb}]: ${suite.name} (${suite.script}) ---`);
    const res = await runSuite(suite);
    const scenarioCredit = res.status === 'PASSED' ? suite.phase7ScenariosCovered : 0;
    suiteResults.push({ ...res, phase7ScenariosCovered: scenarioCredit });

    if (res.infrastructureFailure) {
      infrastructureHalted = true;
      haltReason = `Infrastructure connectivity outage detected during ${suite.name}. Halting subsequent database-dependent suites.`;
      console.error(`\nINFRASTRUCTURE HALT: ${haltReason}`);
    }
  }

  const totalPassed = suiteResults.reduce((acc, r) => acc + r.passed, 0);
  const totalFailed = suiteResults.reduce((acc, r) => acc + r.failed, 0);
  const totalSkipped = suiteResults.reduce((acc, r) => acc + r.skipped, 0);
  const totalDurationMs = Date.now() - overallStart;
  const allPassed = suiteResults.length === SUITES.length && suiteResults.every((r) => r.status === 'PASSED');

  const apiResult = suiteResults.find((r) => r.script === 'scripts/phase7ApiTest.js');
  const endpoints = apiResult?.endpointCounts || { treatment: 0, dentalChart: 0, treatmentSession: 0, total: 0 };
  const coveredRequirements = suiteResults.reduce((acc, r) => acc + (r.phase7ScenariosCovered || 0), 0);

  console.log('\n==============================================================');
  console.log('Dental Care – Step 7.8 Master Test Execution Summary');
  console.log('==============================================================');
  console.log(`Actual connected database: ${lastVerifiedDb}`);
  if (infrastructureHalted) {
    console.log(`Infrastructure status: BLOCKED (${haltReason})`);
  }
  for (const r of suiteResults) {
    console.log(
      `- [${r.status}] ${r.name}: ${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped | ${r.durationMs}ms | exit=${r.exitCode}`
    );
  }
  console.log('--------------------------------------------------------------');
  console.log(`Total executed/accounted test groups: ${totalPassed + totalFailed + totalSkipped} (${totalPassed} passed, ${totalFailed} failed, ${totalSkipped} skipped)`);
  console.log(`Phase 7 coverage requirements: ${coveredRequirements}/175`);
  console.log(`Treatment APIs: ${endpoints.treatment}/19`);
  console.log(`Dental Chart APIs: ${endpoints.dentalChart}/9`);
  console.log(`Treatment Session APIs: ${endpoints.treatmentSession}/8`);
  console.log(`Total endpoint coverage: ${endpoints.total}/36`);
  console.log(`Failed mandatory scenarios: ${totalFailed}`);
  console.log(`Skipped mandatory scenarios: ${totalSkipped}`);
  console.log(`Total duration: ${(totalDurationMs / 1000).toFixed(2)}s`);
  console.log(`Exit code: ${allPassed ? 0 : 1}`);
  console.log('==============================================================\n');

  process.exitCode = allPassed ? 0 : 1;
}

main().catch((err) => {
  console.error(`FATAL runner error: ${sanitizeOutput(err.message)}`);
  process.exitCode = 1;
});
