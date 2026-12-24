// Before attaching the first hostname, check the version that would receive visitors.
import { readFileSync } from 'node:fs';

const [upload, active] = process.argv.slice(2);
const records = readFileSync(upload, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const deployments = records.filter(record => record.type === 'deploy');
const { worker_name, version_id } = deployments[0] ?? {};
const { versions } = JSON.parse(readFileSync(active, 'utf8'));
if (deployments.length !== 1 || worker_name !== 'ttfireplace' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(version_id) ||
    versions?.length !== 1 || versions[0].version_id !== version_id || versions[0].percentage !== 100) {
  throw Error('Cannot confirm the uploaded version is serving all traffic. Leave the domain detached.');
}
console.log('Active ttfireplace version', version_id);
