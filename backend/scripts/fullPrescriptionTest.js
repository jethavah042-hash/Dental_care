/**
 * Phase 8 – Master Prescription Module Test Runner (`npm run test:phase8`).
 * Executes Step 8.1 through Step 8.8 sequentially against dental_care_test (never concurrent),
 * with optional `--with-migration` and `--with-phase7` flags.
 */
const { spawn, spawnSync } = require('child_process');
const path = require('path');

require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose');

const BACKEND_ROOT = path.resolve(__dirname, '..');

function sanitizeOutput(text) {
  return String(text || '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // Ignore already-exited process errors
  }
}

async function runAtlasPreflight() {
  const uri = process.env.MONGODB_URI_TEST;
  if (!uri) {
    throw new Error('MONGODB_URI_TEST is missing from backend/.env.');
  }
  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 25000,
  });
  const dbName = mongoose.connection.name;
  await mongoose.disconnect();
  if (dbName !== 'dental_care_test') {
    throw new Error(`Refusing non-test database: ${dbName}. Expected dental_care_test.`);
  }
  return dbName;
}

function parseSuiteMetrics(stdout, fallbackTarget) {
  const grpMatch = stdout.match(/Executed test groups:\s*(\d+)\s*\((\d+)\s*passed,\s*(\d+)\s*failed,\s*(\d+)\s*skipped\)/i);
  const reqMatch = stdout.match(/Mapped coverage requirements:\s*(\d+)\s*\/\s*(\d+)/i);
  return {
    executed: grpMatch ? Number(grpMatch[1]) : 0,
    passed: grpMatch ? Number(grpMatch[2]) : 0,
    failed: grpMatch ? Number(grpMatch[3]) : 0,
    skipped: grpMatch ? Number(grpMatch[4]) : 0,
    mapped: reqMatch ? Number(reqMatch[1]) : 0,
    target: reqMatch ? Number(reqMatch[2]) : fallbackTarget,
  };
}

let activeChildPid = null;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (activeChildPid) {
      killProcessTree(activeChildPid);
      activeChildPid = null;
    }
    process.exit(1);
  });
}

function runSuiteProcess(suite) {
  return new Promise((resolve) => {
    const start = Date.now();
    const isWin = process.platform === 'win32';
    const child = spawn(suite.command, suite.args, {
      cwd: BACKEND_ROOT,
      shell: false,
      detached: !isWin,
      env: { ...process.env, NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildPid = child.pid;

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, suite.timeoutMs);

    child.stdout.on('data', (chunk) => {
      const s = sanitizeOutput(chunk.toString('utf8'));
      stdout += s;
      process.stdout.write(s);
    });

    child.stderr.on('data', (chunk) => {
      const s = sanitizeOutput(chunk.toString('utf8'));
      stderr += s;
      process.stderr.write(s);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const durationSec = Number(((Date.now() - start) / 1000).toFixed(2));
      const metrics = parseSuiteMetrics(stdout, suite.expectedReqs);
      const combined = `${stdout}\n${stderr}`;
      const infraFailure =
        /IP that isn't whitelisted|ServerSelectionError|MongoNetworkError|MongoNetworkTimeoutError|MongoNotConnectedError|PoolClearedOnNetworkError|topology was destroyed|connection.*is not open|timed out|ECONNREFUSED|querySrv|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up/i.test(
          combined
        );
      const cleanupFailed =
        /Cleanup cannot verify|Remaining synthetic.*fixtures|FAIL:\s*Cleanup/i.test(combined);
      const passed =
        !timedOut &&
        !infraFailure &&
        !cleanupFailed &&
        code === 0 &&
        metrics.failed === 0 &&
        metrics.skipped === 0 &&
        (suite.expectedReqs === 0 || metrics.mapped === suite.expectedReqs);

      resolve({
        name: suite.name,
        command: `${suite.command} ${suite.args.join(' ')}`,
        exitCode: timedOut ? 124 : infraFailure || cleanupFailed ? 1 : code ?? 1,
        timedOut,
        infraFailure,
        cleanupFailed,
        durationSec,
        ...metrics,
        passedSuite: passed,
      });
    });
  });
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  const includeMigration = flags.has('--with-migration') || flags.has('--with-all');
  const includePhase7 = flags.has('--with-phase7') || flags.has('--with-all');

  console.log('\n==============================================================');
  console.log('Dental Care – Phase 8 Master Prescription Test Runner');
  console.log('==============================================================');

  const suites = [
    { name: 'Step 8.1 – Models', label: 'npm run test:step81', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionModelTest.js'], timeoutMs: 180000, expectedReqs: 70 },
    { name: 'Step 8.2 – Validators (Offline)', label: 'npm run test:step82', requiresDb: false, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionValidatorTest.js'], timeoutMs: 120000, expectedReqs: 120 },
    { name: 'Step 8.3 – Medicine & Category Services', label: 'npm run test:step83', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/medicineCatalogueServiceTest.js'], timeoutMs: 300000, expectedReqs: 100 },
    { name: 'Step 8.4 – Prescription Draft Service', label: 'npm run test:step84', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionServiceTest.js'], timeoutMs: 360000, expectedReqs: 140 },
    { name: 'Step 8.5 – Prescription Lifecycle Service', label: 'npm run test:step85', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionLifecycleServiceTest.js'], timeoutMs: 600000, expectedReqs: 160 },
    { name: 'Step 8.6 – Controllers & REST APIs', label: 'npm run test:step86', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionApiTest.js'], timeoutMs: 420000, expectedReqs: 180 },
    { name: 'Step 8.7 – Multilingual PDF Generation', label: 'npm run test:step87', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/prescriptionPdfTest.js'], timeoutMs: 540000, expectedReqs: 120 },
    { name: 'Step 8.8 – Security, Concurrency & E2E', label: 'npm run test:step88', requiresDb: true, command: process.execPath, args: ['--trace-warnings', 'scripts/phase8SecurityWorkflowTest.js'], timeoutMs: 600000, expectedReqs: 200 },
  ];

  if (includeMigration) {
    suites.push({
      name: 'Phase 1-6 – Mongoose 9 Migration Regression',
      label: 'npm run test:migration',
      requiresDb: true,
      command: process.execPath,
      args: ['--trace-warnings', 'scripts/mongoose9MigrationRegressionTest.js'],
      timeoutMs: 240000,
      expectedReqs: 0,
    });
  }
  if (includePhase7) {
    suites.push({
      name: 'Phase 7 – Master Treatment Regression',
      label: 'node --trace-warnings scripts/fullTreatmentTest.js',
      requiresDb: true,
      command: process.execPath,
      args: ['--trace-warnings', 'scripts/fullTreatmentTest.js'],
      timeoutMs: 900000,
      expectedReqs: 0,
    });
  }

  const results = [];
  for (const s of suites) {
    if (s.requiresDb) {
      try {
        const verifiedDb = await runAtlasPreflight();
        console.log(`\nPre-suite Atlas preflight verified (${s.name}): ${verifiedDb}`);
      } catch (err) {
        console.error(`\nPre-suite Atlas preflight failed before ${s.name}: ${sanitizeOutput(err.message)}`);
        console.error('Halting master runner to avoid executing remaining database-dependent suites after confirmed connectivity loss.');
        break;
      }
    }
    console.log(`\n--- Executing: ${s.name} (${s.label || `${s.command} ${s.args.join(' ')}`}) ---`);
    const res = await runSuiteProcess(s);
    activeChildPid = null;
    results.push(res);
    if (res.infraFailure || res.timedOut || res.cleanupFailed) {
      const reason = res.timedOut
        ? 'timeout'
        : res.cleanupFailed
        ? 'cleanup verification failure / connection loss'
        : 'Atlas infrastructure error';
      console.error(`Aborted remaining suites after ${res.name} (${reason}).`);
      break;
    }
  }

  const phase8Results = results.filter((r) => r.name.startsWith('Step 8.'));
  const totalGroupsExecuted = phase8Results.reduce((sum, r) => sum + r.executed, 0);
  const totalGroupsPassed = phase8Results.reduce((sum, r) => sum + r.passed, 0);
  const totalGroupsFailed = phase8Results.reduce((sum, r) => sum + r.failed, 0);
  const totalGroupsSkipped = phase8Results.reduce((sum, r) => sum + r.skipped, 0);
  const totalMapped = phase8Results.reduce((sum, r) => sum + r.mapped, 0);
  const totalTarget = 1090;
  const totalDuration = Number(results.reduce((sum, r) => sum + r.durationSec, 0).toFixed(2));
  const allSuitesOk =
    results.length === suites.length &&
    results.every((r) => r.passedSuite) &&
    totalMapped === totalTarget &&
    totalGroupsFailed === 0 &&
    totalGroupsSkipped === 0;

  console.log('\n==============================================================');
  console.log('Phase 8 Master Prescription Test Runner Summary');
  console.log('==============================================================');
  for (const r of results) {
    console.log(
      `- [${r.passedSuite ? 'PASSED' : 'FAILED'}] ${r.name} | groups=${r.passed}/${r.executed} | reqs=${r.mapped}/${r.target} | ${r.durationSec}s | exit=${r.exitCode}`
    );
  }
  console.log('--------------------------------------------------------------');
  console.log(`Phase 8 Suites Completed: ${phase8Results.length}/8`);
  console.log(`Total Test Groups: ${totalGroupsExecuted} (${totalGroupsPassed} passed, ${totalGroupsFailed} failed, ${totalGroupsSkipped} skipped)`);
  console.log(`Cumulative Phase 8 Coverage: ${totalMapped}/${totalTarget}`);
  console.log(`Total Duration: ${totalDuration}s`);
  const exitCode = allSuitesOk ? 0 : 1;
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal master runner error:', sanitizeOutput(err.message));
  process.exit(1);
});
